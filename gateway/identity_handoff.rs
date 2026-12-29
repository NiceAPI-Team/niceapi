//! Short-lived OAuth authorization requests and browser-bound confirmations.
//! Both the legacy GitHub route and configured providers use this state machine.
use super::*;
use crate::server::Query;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};

const FLOW_TTL: i64 = 5 * 60_000;
const CONFIRM_TTL: i64 = 2 * 60_000;
const MAX_FLOWS: usize = 256;

pub(super) fn require_member(s: &Session) -> Result<()> {
    if !matches!(s.role.as_str(), "member" | "viewer") {
        return Err(Error::forbidden());
    }
    Ok(())
}

pub(super) fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub(super) async fn body(mut resp: reqwest::Response) -> Option<Zeroizing<Vec<u8>>> {
    if !resp.status().is_success() || resp.content_length().is_some_and(|n| n > 65_536) {
        return None;
    }
    let mut bytes = Zeroizing::new(Vec::new());
    while let Some(chunk) = resp.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 65_536 {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

pub(super) struct Flows<T> {
    entries: Mutex<HashMap<String, (i64, Stage<T>)>>,
    remote: Semaphore,
    cookie: &'static str,
    expired: fn() -> Error,
}
enum Stage<T> {
    Started {
        source: String,
        owner: Option<String>,
        state: String,
        verifier: Zeroizing<String>,
    },
    Confirm(Ticket<T>),
    Failed(Error),
}
#[derive(Clone)]
pub(super) struct Ticket<T> {
    pub subject: T,
    pub kind: Action,
    pub expires: i64,
    pub confirmation: String,
    attempts: u8,
}
impl<T> Ticket<T> {
    pub fn new(subject: T, kind: Action, expires: i64) -> Self {
        Self {
            subject,
            kind,
            expires,
            // The same linked identity may have multiple concurrent flows.
            // Only a retry of this exact ticket keeps its confirmation.
            confirmation: token(),
            attempts: 0,
        }
    }
    pub fn matches_intent(&self, d: &V) -> bool {
        d["mode"] == self.mode()
            && d["confirmation"]
                .as_str()
                .is_some_and(|c| same(c, &self.confirmation))
    }

    pub fn mode(&self) -> &'static str {
        match self.kind {
            Action::Bind { .. } => "bind",
            Action::Login { .. } => "login",
        }
    }
}
#[derive(Clone)]
pub(super) enum Action {
    Bind { owner: String },
    Login { uid: String, link: String },
}

impl<T: Clone> Flows<T> {
    pub fn new(cookie: &'static str, expired: fn() -> Error) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            remote: Semaphore::new(6),
            cookie,
            expired,
        }
    }

    fn browser(&self, h: &HeaderMap) -> Option<String> {
        header(h, "cookie")?.split(';').find_map(|entry| {
            let (key, value) = entry.trim().split_once('=')?;
            (key == self.cookie && value.len() == 43).then(|| sha(value))
        })
    }

    pub fn attach(&self, mut r: Response, value: &str) -> Result<Response> {
        let age = if value.is_empty() { 0 } else { FLOW_TTL / 1000 };
        let line = format!(
            "{}={value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={age}",
            self.cookie
        );
        r.headers_mut()
            .append(SET_COOKIE, line.parse().map_err(|_| Error::internal())?);
        Ok(r)
    }

    fn put(&self, key: String, expires: i64, stage: Stage<T>) -> Result<()> {
        let mut states = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let t = now();
        states.retain(|_, (until, _)| *until > t);
        if expires <= t {
            return Err((self.expired)());
        }
        if states.len() >= MAX_FLOWS || states.contains_key(&key) {
            return Err(Error::busy());
        }
        states.insert(key, (expires, stage));
        Ok(())
    }

    pub fn begin(
        &self,
        source: &str,
        owner: Option<String>,
        authorize_url: impl FnOnce(&str, &str) -> String,
    ) -> Result<Response> {
        let nonce = token();
        let state = token();
        let verifier = Zeroizing::new(token());
        let url = authorize_url(&state, &verifier);
        self.put(
            sha(&nonce),
            now() + FLOW_TTL,
            Stage::Started {
                source: source.to_owned(),
                owner,
                state: sha(&state),
                verifier,
            },
        )?;
        self.attach(Json(json!({"url":url})).into_response(), &nonce)
    }

    fn consume(
        &self,
        key: &str,
        provided: &str,
        source: &str,
    ) -> Option<(i64, Option<String>, Zeroizing<String>)> {
        let mut states = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let (
            expires,
            Stage::Started {
                source: expected,
                state,
                ..
            },
        ) = states.get(key)?
        else {
            return None;
        };
        if *expires <= now() || source != expected || !same(state, &sha(provided)) {
            return None;
        }
        // Consume exactly once before any network I/O, including cancellations.
        let (
            expires,
            Stage::Started {
                owner, verifier, ..
            },
        ) = states.remove(key)?
        else {
            return None;
        };
        Some((expires, owner, verifier))
    }

    pub async fn receive<F, Fut>(
        &self,
        h: &HeaderMap,
        mut q: Query,
        source: &str,
        cancelled: Error,
        exchange: F,
    ) -> Option<()>
    where
        F: FnOnce(Zeroizing<String>, Zeroizing<String>, Option<String>) -> Fut,
        Fut: Future<Output = Result<(T, Action)>>,
    {
        let nonce = self.browser(h)?;
        let (until, owner, verifier) = self.consume(&nonce, q.get("state")?, source)?;
        let result = async {
            if q.contains_key("error") {
                return Err(cancelled);
            }
            let _guard = self.remote.try_acquire().map_err(|_| Error::busy())?;
            let code = Zeroizing::new(q.remove("code").ok_or_else(self.expired)?);
            if code.is_empty() || code.len() > 2048 || !code.bytes().all(|c| c.is_ascii_graphic()) {
                return Err((self.expired)());
            }
            exchange(code, verifier, owner).await
        }
        .await;
        let expires = until.min(now() + CONFIRM_TTL);
        let stage = match result {
            Ok((subject, kind)) => Stage::Confirm(Ticket::new(subject, kind, expires)),
            Err(e) => Stage::Failed(e),
        };
        self.put(nonce, expires, stage).ok()
    }

    pub fn peek(&self, h: &HeaderMap) -> Result<Ticket<T>> {
        self.lookup(h, false, |_| true).map(|(_, ticket)| ticket)
    }

    pub fn take(
        &self,
        h: &HeaderMap,
        matches: impl FnOnce(&Ticket<T>) -> bool,
    ) -> Result<(String, Ticket<T>)> {
        self.lookup(h, true, matches)
    }

    fn lookup(
        &self,
        h: &HeaderMap,
        take: bool,
        matches: impl FnOnce(&Ticket<T>) -> bool,
    ) -> Result<(String, Ticket<T>)> {
        let key = self.browser(h).ok_or_else(self.expired)?;
        let mut states = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((until, Stage::Failed(reason))) = states.get(&key)
            && *until > now()
        {
            return Err(Error::new(409, reason.code, reason.message.clone()));
        }
        let Some((until, Stage::Confirm(ticket))) = states.get(&key) else {
            return Err((self.expired)());
        };
        // Match before consuming under the same lock. A stale tab must
        // neither redeem nor discard the ticket of a newer flow.
        if *until <= now() || !matches(ticket) {
            return Err((self.expired)());
        }
        let ticket = ticket.clone();
        if take {
            states.remove(&key);
        }
        Ok((key, ticket))
    }

    pub fn retry(&self, key: String, mut ticket: Ticket<T>) {
        ticket.attempts += 1;
        if ticket.attempts < 4 {
            let _ = self.put(key, ticket.expires, Stage::Confirm(ticket));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const COOKIE: &str = "__Host-nice_github";
    type Book = Flows<String>;
    fn expired() -> Error {
        Error::conflict()
    }
    fn challenge_for(book: &Book, nonce: &str, state: &str) {
        book.put(
            sha(nonce),
            now() + FLOW_TTL,
            Stage::Started {
                source: "github".to_owned(),
                owner: None,
                state: sha(state),
                verifier: Zeroizing::new(token()),
            },
        )
        .unwrap();
    }
    #[test]
    fn github_binds_state_and_pkce_to_exact_browser_and_issuer_once() {
        let flows = Book::new(COOKIE, expired);
        let a = token();
        let b = token();
        let state_a = token();
        let state_b = token();
        challenge_for(&flows, &a, &state_a);
        challenge_for(&flows, &b, &state_b);
        assert!(flows.consume(&sha(&a), &state_b, "github").is_none());
        assert!(flows.consume(&sha(&b), &state_a, "github").is_none());
        assert!(flows.consume(&sha(&a), &state_a, "other").is_none());
        let (_, _, verifier) = flows.consume(&sha(&a), &state_a, "github").unwrap();
        assert_eq!(verifier.len(), 43);
        assert!(flows.consume(&sha(&a), &state_a, "github").is_none());
        flows.entries.lock().unwrap().get_mut(&sha(&b)).unwrap().0 = now() - 1;
        assert!(flows.consume(&sha(&b), &state_b, "github").is_none());
    }
    #[test]
    fn same_identity_tickets_are_distinct_and_only_one_concurrent_consumer_wins() {
        let flows = Book::new(COOKIE, expired);
        let value = token();
        let mut headers = HeaderMap::new();
        headers.insert("cookie", format!("{COOKIE}={value}").parse().unwrap());
        let login = || {
            Ticket::new(
                "12345".to_owned(),
                Action::Login {
                    uid: "u".into(),
                    link: "same-link".into(),
                },
                now() + CONFIRM_TTL,
            )
        };
        let old = login();
        let current = login();
        let stale = json!({"mode":"login","confirmation":old.confirmation});
        let data = json!({"mode":"login","confirmation":current.confirmation});
        let wrong = json!({"mode":"bind","confirmation":current.confirmation});
        flows
            .put(sha(&value), current.expires, Stage::Confirm(current))
            .unwrap();
        assert!(flows.take(&headers, |t| t.matches_intent(&stale)).is_err());
        assert!(flows.take(&headers, |t| t.matches_intent(&wrong)).is_err());
        assert!(flows.peek(&headers).unwrap().matches_intent(&data));
        let start = std::sync::Barrier::new(2);
        let claim = || {
            start.wait();
            flows.take(&headers, |t| t.matches_intent(&data)).is_ok()
        };
        std::thread::scope(|scope| {
            let a = scope.spawn(claim);
            let b = scope.spawn(claim);
            assert_ne!(a.join().unwrap(), b.join().unwrap());
        });
        assert!(flows.take(&headers, |t| t.matches_intent(&data)).is_err());
    }

    #[test]
    fn github_tickets_expire_are_single_use_and_bound_retries() {
        let flows = Book::new(COOKIE, expired);
        let value = token();
        let key = sha(&value);
        let entry = Ticket::new(
            "12345".to_owned(),
            Action::Bind { owner: token() },
            now() + CONFIRM_TTL,
        );
        let mut headers = HeaderMap::new();
        headers.insert("cookie", format!("{COOKIE}={value}").parse().unwrap());
        assert!(
            flows
                .put(key.clone(), now() - 1, Stage::Confirm(entry.clone()))
                .is_err()
        );
        flows
            .put(key.clone(), entry.expires, Stage::Confirm(entry))
            .unwrap();
        assert!(flows.take(&HeaderMap::new(), |_| true).is_err());
        assert!(flows.peek(&headers).is_ok());
        for attempt in 0..4 {
            let (nonce, one) = flows.take(&headers, |_| true).unwrap();
            assert!(flows.take(&headers, |_| true).is_err());
            assert_eq!(one.attempts, attempt);
            flows.retry(nonce, one);
        }
        assert!(flows.take(&headers, |_| true).is_err());
    }
}
