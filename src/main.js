import {version} from './version.js';
import { createApp } from './app.js';
import { options, exclusive, shutdown } from './runtime.js';

process.umask(0o077);
let unlock, app;
try {
  const opts = options();
  unlock = exclusive(opts.dir);
  app = createApp(opts);
  const url = await app.listen(opts.port,opts.host);
  shutdown(app,unlock);
  console.log('NiceAPI v'+version+'  ·  '+url+'  ·  '+app.ctx.db.zone);
  if (app.ctx.setup) console.log('首次初始化口令（请妥善保管）  '+app.ctx.setup);
} catch (error) {
  await app?.close();
  unlock?.();
  console.error('[NiceAPI] '+(error.code==='EADDRINUSE'?'端口已被使用，请设置 NICEAPI_PORT':error.message));
  process.exitCode=1;
}
