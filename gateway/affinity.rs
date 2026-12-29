//! Optional preference among healthy peers. Store only a scoped digest and
//! the last successful channel. The queue bounds memory even on a busy key.
use super::{Lane, Rank, RouteQuery, n};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    time::{Duration, Instant},
};

const CAP: usize = 4096;

#[derive(Clone, Copy)]
pub enum Continuity<'a> {
    Scoped(&'a str),
    // Admin previews supply a channel id, never a production session digest.
    Simulate(&'a str),
}

struct Entry {
    channel: String,
    revision: i64,
    deadline: Instant,
    started: Instant,
    serial: u64,
}

#[derive(Default)]
pub(super) struct History {
    entries: HashMap<String, Entry>,
    recent: VecDeque<(String, u64)>,
    serial: u64,
}

pub(super) struct Pending {
    key: String,
    ttl: Duration,
    started: Instant,
}

#[derive(Clone, Copy)]
pub(super) struct Decision {
    pub code: &'static str,
    pub message: &'static str,
}

pub fn enabled(model: &Value, policy: &str) -> bool {
    policy == "adaptive"
        && matches!(
            model["kind"].as_str(),
            Some("chat" | "responses" | "completion")
        )
        && n(&model["tuning"], "sessionMinutes", 0) > 0
}

impl Pending {
    pub(super) fn new(q: &RouteQuery) -> Option<Self> {
        let Continuity::Scoped(key) = q.continuity? else {
            return None;
        };
        if !enabled(q.model, q.policy) || q.lanes.len() < 2 {
            return None;
        }
        Some(Self {
            key: key.to_owned(),
            ttl: Duration::from_secs(
                n(&q.model["tuning"], "sessionMinutes", 0).clamp(1, 120) as u64 * 60,
            ),
            started: Instant::now(),
        })
    }
}

impl History {
    pub(super) fn forget(&mut self, id: &str) {
        self.entries.retain(|_, e| e.channel != id);
    }
    pub(super) fn report(&mut self, p: &Pending, id: &str, revision: i64, ok: bool) {
        if let Some(current) = self.entries.get(&p.key) {
            if current.started > p.started {
                return;
            }
            if !ok && current.channel == id && current.revision == revision {
                self.entries.remove(&p.key);
            }
        }
        if !ok {
            return;
        }
        while self.recent.len() >= CAP {
            if let Some((old, seq)) = self.recent.pop_front()
                && self.entries.get(&old).is_some_and(|e| e.serial == seq)
            {
                self.entries.remove(&old);
            }
        }
        self.serial = self.serial.wrapping_add(1);
        self.recent.push_back((p.key.clone(), self.serial));
        self.entries.insert(
            p.key.clone(),
            Entry {
                channel: id.to_owned(),
                revision,
                deadline: Instant::now() + p.ttl,
                started: p.started,
                serial: self.serial,
            },
        );
    }
    fn previous<'a>(&'a self, hint: Continuity<'a>, lanes: &[Lane]) -> Option<&'a str> {
        match hint {
            Continuity::Simulate(id) => Some(id),
            Continuity::Scoped(key) => {
                let e = self.entries.get(key)?;
                if e.deadline <= Instant::now()
                    || !lanes
                        .iter()
                        .any(|l| l.id == e.channel && l.version == e.revision)
                {
                    return None;
                }
                Some(&e.channel)
            }
        }
    }
    pub(super) fn apply(&self, q: &RouteQuery, rows: &mut [Rank]) -> Option<Decision> {
        let hint = q.continuity?;
        if !enabled(q.model, q.policy) || q.lanes.len() < 2 || rows.is_empty() {
            return None;
        }
        let explain = |code, message| Some(Decision { code, message });
        let Some(id) = self.previous(hint, q.lanes) else {
            return explain("new", "按当前表现选路，成功后记住本次线路");
        };
        let index = rows.iter().position(|r| q.lanes[r.index].id == id)?;
        let old = &rows[index];
        let best = &rows[0];
        if old.reason.is_some() || old.degraded || old.breach {
            return explain("unavailable", "上次线路不可用或表现异常，按当前策略选路");
        }
        if old.priority != best.priority {
            return explain("priority", "优先使用更高优先级线路");
        }
        if old.cold != best.cold {
            return explain("sampling", "采样阶段不同，按正常采样策略选路");
        }
        let slack = n(&q.model["tuning"], "sessionSlack", 12).clamp(0, 50);
        if old.score * 100.0 > best.score * (100 + slack) as f64 {
            return explain("slower", "上次线路评分超出容差，选择更快线路");
        }
        rows[..=index].rotate_right(1);
        if index == 0 {
            explain("optimal", "上次线路仍是首选，继续使用")
        } else {
            explain("reused", "评分差距在容差内，优先沿用上次线路")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn next(id: &str) -> Pending {
        Pending {
            key: id.into(),
            started: Instant::now(),
            ttl: Duration::from_secs(60),
        }
    }
    #[test]
    fn history_bounds_expiry_and_out_of_order_reports() {
        let mut h = History::default();
        let old = Pending {
            started: Instant::now() - Duration::from_secs(3),
            ..next("a")
        };
        let fresh = next("a");
        h.report(&fresh, "north", 1, true);
        h.report(&old, "south", 1, true);
        h.report(&old, "north", 1, false);
        assert_eq!(h.entries["a"].channel, "north");
        h.report(&fresh, "north", 1, false);
        assert!(h.entries.is_empty());
        h.report(
            &Pending {
                ttl: Duration::ZERO,
                ..next("a")
            },
            "north",
            1,
            true,
        );
        let mut lanes = [super::super::tests::lane("north")];
        assert!(h.previous(Continuity::Scoped("a"), &lanes).is_none());
        for i in 0..=CAP {
            h.report(&next(&i.to_string()), "north", 1, true);
        }
        assert_eq!(h.entries.len(), CAP);
        assert!(!h.entries.contains_key("0"));
        assert!(h.previous(Continuity::Scoped("1"), &lanes).is_some());
        lanes[0].version += 1;
        assert!(h.previous(Continuity::Scoped("1"), &lanes).is_none());
        h.forget("north");
        assert!(h.entries.is_empty());
    }
}
