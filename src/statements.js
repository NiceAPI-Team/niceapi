import {check,choice,integer,now,periodStart,dateKey,str} from './lib.js';
import {csvCell,windowFor} from './reports.js';
import {wallet} from './teams.js';
import {usd} from './money.js';

const kinds=['','credit','debit','voucher','usage','refund','reward','purchase','deposit'];
function lines(db,q,user,download){
  const pid=str(q.get('project'),'项目',128);
  check(user.role==='admin'||user.project===pid,'项目权限不足','forbidden',403);
  const kind=choice(q.get('kind')||'',kinds,'流水类型');
  const range=choice(q.get('range')||'all',['all','today','7d','month','30d','previous','custom'],'流水周期');
  const ts=now(),end=periodStart(ts,db.zone);
  const [from,to]=range==='all'?[0,ts+1]:range==='previous'?[periodStart(end-1,db.zone),end]:windowFor(q,db.zone,ts);
  const before=download?Number.MAX_SAFE_INTEGER:integer(Number(q.get('before')||Number.MAX_SAFE_INTEGER),'翻页',1,Number.MAX_SAFE_INTEGER);
  const extra=!download&&user.role==='admin'?',actor,note':'';
  const rows=db.all(`SELECT id,at,kind,amount,balance,ref${extra} FROM movements
    WHERE project=? AND id<? AND at>=? AND at<?${kind?' AND kind=?':''}
    ORDER BY id DESC LIMIT ?`,pid,before,from,to,...(kind?[kind]:[]),download?10001:51);
  return {pid,rows};
}

export function movements(db,q,user){
  const {pid,rows}=lines(db,q,user,false);
  return {wallet:wallet(db,pid),rows:rows.slice(0,50),more:rows.length>50};
}

export function statementCSV(db,q,user){
  const {pid,rows}=lines(db,q,user,true);
  check(rows.length<=10000,'匹配的流水超过 10000 条，请缩短时间范围或选择一种类型');
  const data=['id,utc,billingDate,project,kind,amountUSD,balanceUSD,reference'];
  // Keep numeric cells numeric. Only ledger integers go through usd().
  // Never export application notes or operator identities to members.
  for(const r of rows.reverse())data.push([r.id,csvCell(new Date(r.at).toISOString()),csvCell(dateKey(r.at,db.zone)),
    csvCell(pid),csvCell(r.kind),usd(r.amount),usd(r.balance),csvCell(r.ref)].join(','));
  return {kind:'movements',filename:'wallet',body:'\ufeff'+data.join('\r\n')+'\r\n',count:rows.length};
}
