-- NiceAPI SQLite v16. Generated from an empty Alpha.2 store by scripts/rust-schema.mjs.
CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  budget INTEGER, enabled INTEGER NOT NULL, version INTEGER NOT NULL, created INTEGER NOT NULL
) STRICT;

CREATE TABLE users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','member','viewer')), project TEXT REFERENCES projects(id),
  enabled INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
  hash TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id), csrf TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;

CREATE INDEX session_expiry ON sessions(expires);

CREATE TABLE channels (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, provider TEXT NOT NULL, url TEXT NOT NULL,
  secret TEXT NOT NULL, enabled INTEGER NOT NULL, timeout INTEGER NOT NULL, parallel INTEGER NOT NULL,
  version INTEGER NOT NULL, created INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, limits TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE TABLE models (
  name TEXT PRIMARY KEY, kind TEXT NOT NULL, policy TEXT NOT NULL, attempts INTEGER NOT NULL, maxOutput INTEGER NOT NULL,
  lanes TEXT NOT NULL, enabled INTEGER NOT NULL, version INTEGER NOT NULL, created INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0, tuning TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE TABLE prices (
  id INTEGER PRIMARY KEY, model TEXT NOT NULL REFERENCES models(name), rate TEXT NOT NULL,
  at INTEGER NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL
) STRICT;

CREATE INDEX price_lookup ON prices(model, id DESC);

CREATE TABLE model_versions (
  model TEXT NOT NULL REFERENCES models(name), revision INTEGER NOT NULL, spec TEXT NOT NULL,
  at INTEGER NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (model,revision)
) STRICT;

CREATE TABLE keys (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, project TEXT NOT NULL REFERENCES projects(id), hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL, models TEXT NOT NULL, budget INTEGER, period TEXT NOT NULL, modelCaps TEXT NOT NULL,
  rpm INTEGER NOT NULL, parallel INTEGER NOT NULL, expires INTEGER, enabled INTEGER NOT NULL,
  version INTEGER NOT NULL, created INTEGER NOT NULL, revoked INTEGER, lastUsed INTEGER
, windows TEXT NOT NULL DEFAULT '{}') STRICT;

CREATE INDEX keys_by_project ON keys(project);

CREATE TABLE key_grace (
  key TEXT PRIMARY KEY REFERENCES keys(id), hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
  expires INTEGER NOT NULL, lastUsed INTEGER, accepted INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX grace_expiry ON key_grace(expires);

CREATE TABLE requests (
  id TEXT PRIMARY KEY, started INTEGER NOT NULL, ended INTEGER, key TEXT NOT NULL REFERENCES keys(id),
  project TEXT NOT NULL REFERENCES projects(id), model TEXT NOT NULL, provider TEXT, channel TEXT,
  endpoint TEXT NOT NULL, stream INTEGER NOT NULL, upstream TEXT, returned TEXT,
  status TEXT NOT NULL, outcome TEXT, http INTEGER, error TEXT, hold INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL,
  charged INTEGER NOT NULL DEFAULT 0, cost INTEGER, price INTEGER NOT NULL REFERENCES prices(id),
  rate TEXT NOT NULL, wholesale TEXT, usage TEXT, receipt TEXT, trail TEXT NOT NULL DEFAULT '[]',
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0,
  ttft INTEGER, elapsed INTEGER, dedup TEXT, note TEXT, accountDay INTEGER NOT NULL, UNIQUE(key,dedup)
) STRICT;

CREATE INDEX request_time ON requests(started DESC);

CREATE INDEX request_project ON requests(project,started DESC);

CREATE INDEX request_key ON requests(key,started DESC);

CREATE INDEX request_key_model ON requests(key,model,started DESC);

CREATE INDEX request_status ON requests(status,started DESC);

CREATE INDEX request_model ON requests(model,started DESC);

CREATE INDEX request_channel ON requests(channel,started DESC);

CREATE INDEX request_pending ON requests(key) WHERE status='pending';

CREATE TABLE usage_daily (
  project TEXT NOT NULL,key TEXT NOT NULL,model TEXT NOT NULL,accountDay INTEGER NOT NULL,
  charged INTEGER NOT NULL CHECK(charged>=0),hold INTEGER NOT NULL CHECK(hold>=0),
  PRIMARY KEY (key,accountDay,model)
) STRICT;

CREATE INDEX daily_project ON usage_daily(project,accountDay);

CREATE INDEX daily_model ON usage_daily(key,model,accountDay);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL,
  detail TEXT NOT NULL
) STRICT;

CREATE INDEX audit_time ON audit(at DESC);

CREATE TRIGGER daily_insert AFTER INSERT ON requests BEGIN INSERT INTO usage_daily VALUES(NEW.project,NEW.key,NEW.model,NEW.accountDay,NEW.charged,NEW.hold) ON CONFLICT(key,accountDay,model) DO UPDATE SET charged=charged+NEW.charged,hold=hold+NEW.hold; END;

CREATE TRIGGER daily_update AFTER UPDATE OF charged, hold ON requests BEGIN UPDATE usage_daily SET charged=charged+(NEW.charged-OLD.charged),hold=hold+(NEW.hold-OLD.hold) WHERE key=OLD.key AND model=OLD.model AND accountDay=OLD.accountDay; SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing usage rollup') END; END;

CREATE TRIGGER request_identity BEFORE UPDATE OF started,project,key,model,accountDay ON requests BEGIN SELECT RAISE(ABORT,'immutable usage dimensions'); END;

CREATE TABLE project_rules (project TEXT PRIMARY KEY REFERENCES projects(id), models TEXT NOT NULL, rpm INTEGER NOT NULL, parallel INTEGER NOT NULL, expires INTEGER, prepaid INTEGER NOT NULL, windows TEXT NOT NULL DEFAULT '{}', perKey TEXT NOT NULL DEFAULT '{}') STRICT;

CREATE TABLE invitations (id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), role TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER, member TEXT REFERENCES users(id), revoked INTEGER) STRICT;

CREATE TABLE wallets (project TEXT PRIMARY KEY REFERENCES projects(id), balance INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, CHECK(balance>=held AND held>=0 AND balance<=1000000000000000)) STRICT;

CREATE TABLE movements (id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), at INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL, balance INTEGER NOT NULL, ref TEXT NOT NULL, note TEXT NOT NULL) STRICT;

CREATE INDEX movements_project ON movements(project,id DESC);

CREATE TABLE reservations (request TEXT PRIMARY KEY REFERENCES requests(id), project TEXT NOT NULL REFERENCES wallets(project)) STRICT;

CREATE TABLE vouchers (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, amount INTEGER NOT NULL, project TEXT REFERENCES projects(id), created INTEGER NOT NULL, expires INTEGER NOT NULL, claimed INTEGER, claimant TEXT REFERENCES users(id), target TEXT REFERENCES projects(id), revoked INTEGER) STRICT;

CREATE INDEX vouchers_issued ON vouchers(created DESC);

CREATE INDEX request_project_pending ON requests(project) WHERE status='pending';

CREATE TABLE authenticators (
  user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret TEXT NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL
) STRICT;

CREATE TABLE recovery_codes (
  user TEXT NOT NULL REFERENCES authenticators(user) ON DELETE CASCADE,
  digest TEXT NOT NULL, PRIMARY KEY (user,digest)
) STRICT;

CREATE TABLE enrollments (
  session TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
  secret TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;

CREATE TABLE session_devices (
  session TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
  device TEXT NOT NULL, started INTEGER NOT NULL
) STRICT;

CREATE TABLE plans (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, version INTEGER NOT NULL,
  terms TEXT NOT NULL, enabled INTEGER NOT NULL, created INTEGER NOT NULL
) STRICT;

CREATE TABLE schedules (
  project TEXT PRIMARY KEY REFERENCES projects(id), version INTEGER NOT NULL, fallback TEXT NOT NULL
) STRICT;

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), plan TEXT NOT NULL REFERENCES plans(id),
  snapshot TEXT NOT NULL, starts INTEGER NOT NULL, ends INTEGER NOT NULL, anchor INTEGER NOT NULL,
  cancelled INTEGER, actor TEXT NOT NULL, note TEXT NOT NULL, created INTEGER NOT NULL, CHECK(ends>starts)
) STRICT;

CREATE INDEX subscription_time ON subscriptions(project,ends DESC) WHERE cancelled IS NULL;

CREATE TABLE cycles (
  subscription TEXT NOT NULL REFERENCES subscriptions(id), start INTEGER NOT NULL, end INTEGER NOT NULL,
  quota INTEGER NOT NULL, held INTEGER NOT NULL, charged INTEGER NOT NULL, PRIMARY KEY(subscription,start),
  CHECK(held>=0 AND charged>=0 AND held+charged<=quota)
) STRICT;

CREATE TABLE coverage (
  request TEXT PRIMARY KEY REFERENCES requests(id), subscription TEXT NOT NULL, start INTEGER NOT NULL,
  reserved INTEGER NOT NULL CHECK(reserved>=0), FOREIGN KEY(subscription,start) REFERENCES cycles(subscription,start)
) STRICT;

CREATE INDEX covered_cycle ON coverage(subscription,start);

CREATE TRIGGER cover_move AFTER UPDATE OF charged,hold ON requests
WHEN EXISTS(SELECT 1 FROM coverage WHERE request=NEW.id) BEGIN
  UPDATE cycles SET
    held=held+(SELECT min(NEW.hold,reserved)-min(OLD.hold,reserved) FROM coverage WHERE request=NEW.id),
    charged=charged+(SELECT min(NEW.charged,reserved)-min(OLD.charged,reserved) FROM coverage WHERE request=NEW.id)
    WHERE (subscription,start)=(SELECT subscription,start FROM coverage WHERE request=NEW.id);
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing subscription cycle') END;
END;

CREATE TRIGGER prepaid_split_move AFTER UPDATE OF charged,hold ON requests
WHEN EXISTS(SELECT 1 FROM reservations WHERE request=NEW.id) BEGIN
  UPDATE wallets SET
    balance=balance+max(0,OLD.charged-coalesce((SELECT reserved FROM coverage WHERE request=NEW.id),0))
      -max(0,NEW.charged-coalesce((SELECT reserved FROM coverage WHERE request=NEW.id),0)),
    held=held+max(0,NEW.hold-coalesce((SELECT reserved FROM coverage WHERE request=NEW.id),0))
      -max(0,OLD.hold-coalesce((SELECT reserved FROM coverage WHERE request=NEW.id),0)),version=version+1
    WHERE project=NEW.project;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing settlement wallet') END;
  INSERT INTO movements(project,at,actor,kind,amount,balance,ref,note)
    SELECT NEW.project,CAST(unixepoch('subsec')*1000 AS INTEGER),'system',
      CASE WHEN NEW.charged>OLD.charged THEN 'usage' ELSE 'refund' END,
      max(0,OLD.charged-coalesce(c.reserved,0))-max(0,NEW.charged-coalesce(c.reserved,0)),w.balance,NEW.id,''
    FROM wallets w LEFT JOIN coverage c ON c.request=NEW.id
    WHERE w.project=NEW.project AND max(0,OLD.charged-coalesce(c.reserved,0))!=max(0,NEW.charged-coalesce(c.reserved,0));
END;

CREATE TABLE model_drafts (
  name TEXT PRIMARY KEY, spec TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL
) STRICT;

CREATE TABLE response_links (
  digest TEXT PRIMARY KEY, origin TEXT NOT NULL, project TEXT NOT NULL REFERENCES projects(id),
  key TEXT NOT NULL REFERENCES keys(id), model TEXT NOT NULL REFERENCES models(name),
  channel TEXT NOT NULL REFERENCES channels(id), epoch INTEGER NOT NULL, upstream TEXT NOT NULL,
  context INTEGER NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL
) STRICT;

CREATE INDEX link_expiry ON response_links(expires);

CREATE INDEX link_owner ON response_links(key);

CREATE INDEX link_model ON response_links(model);

CREATE INDEX link_channel ON response_links(channel);

CREATE TABLE video_tasks (
  id TEXT PRIMARY KEY, request TEXT NOT NULL UNIQUE REFERENCES requests(id),
  phase TEXT NOT NULL, epoch INTEGER NOT NULL, origin TEXT NOT NULL,
  spec TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, next INTEGER,
  failures INTEGER NOT NULL DEFAULT 0, data TEXT, detail TEXT, expires INTEGER
) STRICT;

CREATE INDEX video_due ON video_tasks(next) WHERE next IS NOT NULL;

CREATE INDEX video_expiry ON video_tasks(expires) WHERE expires IS NOT NULL;

CREATE INDEX video_created ON video_tasks(created DESC);

CREATE TABLE pool_members(channel TEXT PRIMARY KEY REFERENCES channels(id),root TEXT NOT NULL REFERENCES channels(id)) STRICT;

CREATE INDEX pool_root ON pool_members(root);

CREATE TABLE inventory(
  channel TEXT PRIMARY KEY REFERENCES channels(id),minutes INTEGER NOT NULL DEFAULT 0,due INTEGER,
  checked INTEGER,latency INTEGER,error TEXT,failures INTEGER NOT NULL DEFAULT 0,
  confirmed TEXT,latest TEXT,items INTEGER,added INTEGER NOT NULL DEFAULT 0,removed INTEGER NOT NULL DEFAULT 0,
  history TEXT NOT NULL DEFAULT '[]',revision INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX inventory_due ON inventory(due) WHERE due IS NOT NULL;

CREATE TABLE incidents (
  id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, code TEXT NOT NULL, level TEXT NOT NULL, title TEXT NOT NULL, hint TEXT NOT NULL,
  action TEXT NOT NULL, value TEXT NOT NULL, opened INTEGER NOT NULL, resolved INTEGER,
  owner TEXT, muted INTEGER, version INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE UNIQUE INDEX incident_once ON incidents(fingerprint) WHERE resolved IS NULL;

CREATE INDEX incident_active ON incidents(resolved,opened);

CREATE INDEX incident_opened ON incidents(opened DESC);

CREATE TABLE incident_events (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, incident TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, actor TEXT, event TEXT NOT NULL, minutes INTEGER,
  delivery TEXT NOT NULL, endpoint TEXT, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER, code INTEGER
) STRICT;

CREATE INDEX incident_timeline ON incident_events(incident,seq);

CREATE INDEX incident_delivery ON incident_events(due) WHERE delivery='waiting';

CREATE TABLE price_releases(
  id TEXT PRIMARY KEY, created INTEGER NOT NULL, actor TEXT NOT NULL,
  reason TEXT NOT NULL, status TEXT NOT NULL, scheduled INTEGER, finished INTEGER,
  revision TEXT NOT NULL UNIQUE, items TEXT NOT NULL, undo TEXT,
  issue TEXT, acknowledged INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX releases_due ON price_releases(scheduled) WHERE status='scheduled';

CREATE INDEX releases_date ON price_releases(created DESC);

CREATE TABLE batch_files(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES keys(id), project TEXT NOT NULL,
  role TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE batch_chunks(
  file TEXT NOT NULL REFERENCES batch_files(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, content TEXT NOT NULL, PRIMARY KEY(file,seq)
) STRICT, WITHOUT ROWID;

CREATE TABLE batches(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES keys(id), project TEXT NOT NULL,
  created INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL,
  started INTEGER, ended INTEGER, cancelling INTEGER, due INTEGER NOT NULL,
  source TEXT NOT NULL UNIQUE, endpoint TEXT NOT NULL, model TEXT NOT NULL, price INTEGER NOT NULL,
  version INTEGER NOT NULL, total INTEGER NOT NULL, reserve INTEGER NOT NULL, allocated INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
  running TEXT, sent TEXT NOT NULL DEFAULT '[]', wait TEXT, metadata TEXT,
  ttl INTEGER NOT NULL, grant TEXT, output TEXT, errors TEXT,
  idem TEXT, fingerprint TEXT, purge INTEGER, restored INTEGER NOT NULL DEFAULT 0, UNIQUE(owner,idem)
) STRICT;

CREATE INDEX batch_file_owner ON batch_files(owner,created);

CREATE INDEX batch_file_expiry ON batch_files(expires);

CREATE INDEX batch_due ON batches(due) WHERE ended IS NULL;

CREATE INDEX batch_owner ON batches(owner,created);

CREATE INDEX batch_expiry ON batches(purge) WHERE purge IS NOT NULL;

CREATE TABLE service_daily (
    model TEXT NOT NULL,accountDay INTEGER NOT NULL,n INTEGER NOT NULL,ok INTEGER NOT NULL,
    PRIMARY KEY(model,accountDay), CHECK(n>=0 AND ok>=0 AND n>=ok)
  ) STRICT, WITHOUT ROWID;

CREATE TRIGGER service_insert AFTER INSERT ON requests WHEN NEW.endpoint NOT IN ('countMessages','countGenerate','countResponses') AND
  (NEW.outcome IN ('ok','partial') OR (NEW.outcome='failed' AND (NEW.http>=500 OR NEW.http IN (408,429)))) BEGIN INSERT INTO service_daily VALUES(NEW.model,NEW.accountDay,1,NEW.outcome='ok')
   ON CONFLICT(model,accountDay) DO UPDATE SET n=n+1,ok=ok+(NEW.outcome='ok'); END;

CREATE TRIGGER service_add AFTER UPDATE OF outcome,http ON requests WHEN NEW.endpoint NOT IN ('countMessages','countGenerate','countResponses') AND
  (NEW.outcome IN ('ok','partial') OR (NEW.outcome='failed' AND (NEW.http>=500 OR NEW.http IN (408,429)))) BEGIN INSERT INTO service_daily VALUES(NEW.model,NEW.accountDay,1,NEW.outcome='ok')
   ON CONFLICT(model,accountDay) DO UPDATE SET n=n+1,ok=ok+(NEW.outcome='ok'); END;

CREATE TRIGGER service_revert AFTER UPDATE OF outcome,http ON requests WHEN OLD.endpoint NOT IN ('countMessages','countGenerate','countResponses') AND
  (OLD.outcome IN ('ok','partial') OR (OLD.outcome='failed' AND (OLD.http>=500 OR OLD.http IN (408,429)))) BEGIN
      UPDATE service_daily SET n=n-1,ok=ok-(OLD.outcome='ok') WHERE model=OLD.model AND accountDay=OLD.accountDay;
    END;

CREATE TABLE refunds (
    id TEXT PRIMARY KEY, request TEXT NOT NULL REFERENCES requests(id),
    seq INTEGER NOT NULL CHECK(seq>=0), at INTEGER NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
    UNIQUE(request,seq)
  ) STRICT;

CREATE INDEX refunds_by_time ON refunds(at DESC,id DESC);

CREATE TABLE monitors (
  id TEXT PRIMARY KEY,model TEXT NOT NULL REFERENCES models(name),channel TEXT NOT NULL REFERENCES channels(id),
  modelVersion INTEGER NOT NULL,channelVersion INTEGER NOT NULL,config TEXT NOT NULL,
  enabled INTEGER NOT NULL,version INTEGER NOT NULL,updated INTEGER NOT NULL,due INTEGER,reason TEXT,
  failures INTEGER NOT NULL DEFAULT 0,UNIQUE(model,channel)
) STRICT;

CREATE INDEX monitor_due ON monitors(due) WHERE enabled=1;

CREATE INDEX monitor_channel ON monitors(channel);

CREATE TABLE measurements (
  id TEXT PRIMARY KEY,monitor TEXT NOT NULL REFERENCES monitors(id),version INTEGER NOT NULL,
  started INTEGER NOT NULL,ended INTEGER,manual INTEGER NOT NULL,stream INTEGER NOT NULL,
  upstream TEXT NOT NULL,status TEXT NOT NULL,error TEXT,http INTEGER,ttft INTEGER,tps REAL,elapsed INTEGER,
  planned INTEGER NOT NULL,cost INTEGER,accounted INTEGER NOT NULL,input INTEGER,output INTEGER,
  CHECK(accounted>=0 AND planned>=0)
) STRICT;

CREATE INDEX measurement_time ON measurements(started);

CREATE INDEX measurement_monitor ON measurements(monitor,started DESC);

CREATE UNIQUE INDEX measurement_active ON measurements(monitor) WHERE ended IS NULL;

CREATE TRIGGER monitor_channel_change AFTER UPDATE OF version ON channels WHEN NEW.version!=OLD.version BEGIN
  UPDATE monitors SET enabled=0,due=NULL,reason='channel_changed',version=version+1 WHERE channel=NEW.id AND enabled=1;
END;

CREATE TRIGGER monitor_model_change AFTER UPDATE OF version ON models WHEN NEW.version!=OLD.version BEGIN
  UPDATE monitors SET enabled=0,due=NULL,reason='model_changed',version=version+1 WHERE model=NEW.name AND enabled=1;
END;

CREATE TABLE subscription_daily(
    subscription TEXT NOT NULL REFERENCES subscriptions(id),accountDay INTEGER NOT NULL,
    charged INTEGER NOT NULL CHECK(charged>=0), held INTEGER NOT NULL CHECK(held>=0),
    PRIMARY KEY(subscription,accountDay)
  ) STRICT, WITHOUT ROWID;

CREATE TRIGGER subscription_day_insert AFTER INSERT ON coverage BEGIN
    INSERT INTO subscription_daily SELECT NEW.subscription,r.accountDay,r.charged,r.hold FROM requests r WHERE r.id=NEW.request
      ON CONFLICT(subscription,accountDay) DO UPDATE SET charged=charged+excluded.charged,held=held+excluded.held;
    SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing covered request') END;
  END;

CREATE TRIGGER subscription_day_update AFTER UPDATE OF charged,hold ON requests
    WHEN EXISTS(SELECT 1 FROM coverage WHERE request=NEW.id) BEGIN
    UPDATE subscription_daily SET charged=charged+(NEW.charged-OLD.charged),held=held+(NEW.hold-OLD.hold)
      WHERE subscription=(SELECT subscription FROM coverage WHERE request=NEW.id) AND accountDay=NEW.accountDay;
    SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing subscription day') END;
  END;

CREATE TABLE reward_accounts(
  user TEXT PRIMARY KEY REFERENCES users(id),balance INTEGER NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 1000000000000000),
  earned INTEGER NOT NULL DEFAULT 0 CHECK(earned>=balance),version INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE reward_entries(
  id INTEGER PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id),at INTEGER NOT NULL,day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('daily','invite','welcome','transfer')),
  amount INTEGER NOT NULL, balance INTEGER NOT NULL CHECK(balance>=0),ref TEXT NOT NULL,
  project TEXT REFERENCES projects(id), UNIQUE(user,kind,ref),
  CHECK((kind='transfer' AND project IS NOT NULL AND amount<0) OR (kind!='transfer' AND project IS NULL AND amount>0))
) STRICT;

CREATE INDEX rewards_member ON reward_entries(user,id DESC);

CREATE INDEX rewards_calendar ON reward_entries(user,day) WHERE kind='daily';

CREATE INDEX rewards_month ON reward_entries(day,amount) WHERE amount>0;

CREATE TABLE referral_links(
  owner TEXT PRIMARY KEY REFERENCES users(id),digest TEXT NOT NULL UNIQUE,sealed TEXT NOT NULL,created INTEGER NOT NULL
) STRICT;

CREATE TABLE referrals(
  id TEXT PRIMARY KEY, inviter TEXT NOT NULL REFERENCES users(id), entrant TEXT NOT NULL UNIQUE REFERENCES users(id),
  project TEXT NOT NULL UNIQUE REFERENCES projects(id), created INTEGER NOT NULL, decided INTEGER,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','declined')), gift INTEGER NOT NULL, bonus INTEGER NOT NULL,
  CHECK(inviter!=entrant)
) STRICT;

CREATE INDEX referral_status ON referrals(status,created);

CREATE INDEX referral_owner ON referrals(inviter,created DESC);

CREATE UNIQUE INDEX reward_move ON movements(ref) WHERE kind='reward';

CREATE TABLE deposits(
  id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),applicant TEXT NOT NULL REFERENCES users(id),
  intent TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,amount INTEGER NOT NULL CHECK(amount>0),
  method TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL,decision TEXT NOT NULL DEFAULT '',
  remote TEXT UNIQUE, UNIQUE(applicant,intent)
) STRICT;

CREATE INDEX deposit_history ON deposits(project,created DESC);

CREATE INDEX deposit_actor ON deposits(applicant,created DESC);

CREATE INDEX deposit_review ON deposits(status,created);

CREATE UNIQUE INDEX deposit_credit ON movements(ref) WHERE kind='deposit';

CREATE UNIQUE INDEX purchase_debit ON movements(ref) WHERE kind='purchase';

CREATE INDEX movement_time ON movements(project,at);

CREATE TABLE purchases(
  id TEXT PRIMARY KEY REFERENCES subscriptions(id),buyer TEXT NOT NULL REFERENCES users(id),
  intent TEXT NOT NULL,amount INTEGER NOT NULL CHECK(amount>0),UNIQUE(buyer,intent)
) STRICT;
PRAGMA user_version=16;
