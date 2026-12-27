// Import a view or a dialog only on first use. Modules that share form
// events are registered together. The console test checks this index.
export const groups=[
  {load:()=>Promise.all([import('./overview.js'),import('./member.js')]),
    views:'home desk profile',actions:'nav-restore inbox favorite-model profile-tab profile-open show-wallet keys-for desk-logs'},
  {load:()=>Promise.all([import('./access.js')]),
    views:'keys projects',actions:'new-key edit-key key-more rotate revoke retire-previous copy-once try-once key-logs project-logs new-project edit-project project-key new-user edit-user'},
  {load:()=>Promise.all([import('./logs.js')]),
    views:'logs',actions:'receipt review refund log-page clear-log export'},
  {editor:true,load:()=>Promise.all([import('./models.js')]),
    views:'models catalog',actions:'quote compare versions model-menu restore-price restore-spec model-logs model-archive model-toggle'},
  {load:()=>Promise.all([import('./security.js')]),
    views:'',actions:'security mfa-action end-device copy-factor copy-codes save-codes'},
  {load:()=>Promise.all([import('./operations.js'),import('./incidents.js'),import('./reference.js')]),
    views:'audit health settings',actions:'audit-detail audit-object audit-latest audit-first audit-next error-logs single-lanes incidents incident incident-set incident-page incident-filter incident-return api-detail'},
  {load:()=>Promise.all([import('./play.js'),import('./batch.js')]),
    views:'play',actions:'task-open task-link recent-tasks lab-halt lab-reset lab-copy lab-save lab-image snippet play-code thread-show thread-forget play-mode lab-quote language copy-snippet demo-key check-key estimate halt reset-play batch-reset batch-format batch-sample batch-export batch-launch batch-history batch-files batch-copy batch-refresh batch-code batch-copy-code batch-open batch-cancel batch-remove batch-download batch-unsent'},
  {load:()=>Promise.all([import('./rewards.js')]), style:'rewards',
    views:'rewards',actions:'reward-month reward-page reward-edit reward-check reward-link reward-transfer reward-reviews reward-history reward-code reward-link-stop reward-rotate reward-no reward-yes'},
  {load:()=>Promise.all([import('./wallet.js'),import('./subscriptions.js'),import('./storefront.js')]), style:'wallet',
    views:'wallet',actions:'redeem adjust vouchers invitations invite-create issue-code copy-issued invite-revoke voucher-revoke wallet-page wallet-clear wallet-export wallet-period wallet-mask wallet-config deposit-start deposit-list deposit-queue deposit-handle deposit-page deposit-sync deposit-value buy-plan templates edit-plan assign-plan term-list end-plan'},
  {editor:true,load:()=>Promise.all([import('./channels.js')]),
    views:'channels',actions:'all-channels new-channel edit-channel channel-menu toggle-channel archive-channel channel-logs discover channel-only channel-new-model found-model'},
  {load:()=>Promise.all([import('./editor.js')]),
    views:'',actions:'new-model edit-model add-lane remove-lane add-variant remove-variant bulk-json clone-model'},
  {load:()=>Promise.all([import('./insights.js')]), style:'insights',
    views:'insights refunds',actions:'open-insights analyze-log open-refunds analysis-refunds analysis-back analysis-page analysis-filter analysis-reset analysis-clear analysis-help inspect-metric focus-analysis inspect-requests inspect-error inspect-review credit-csv breakdown basis'},
  {editor:true,load:()=>Promise.all([import('./migration.js')]),
    views:'',actions:'migrate-new-api copy-migrate draft-list draft-edit draft-delete'},
  {load:()=>Promise.all([import('./monitor.js')]), style:'monitor',
    views:'monitor',actions:'ack-check lane-monitor new-check edit-check check-back check-log pause-check send-check monitor-view monitor-guide'},
  {load:()=>Promise.all([import('./pools.js')]),
    views:'',actions:'expand-pool pool-all pool-members batch-check pick-checks inspect-now inventory'},
  {load:()=>Promise.all([import('./pricing.js')]),
    views:'',actions:'bulk-price sheet-new sheet-back sheet-mode sheet-page sheet-select sheet-apply sheet-revert sheet-undo price-history price-release release-list release-page release-ack release-reverse release-cancel'},
  {editor:true,load:()=>Promise.all([import('./simulator.js')]),
    views:'',actions:'simulate sim-use sim-try sim-cut sim-reset'},
  {load:()=>Promise.all([import('./site-admin.js')]),
    views:'',actions:'site-edit site-back site-hide'},
  {load:()=>Promise.all([import('./status-admin.js')]), style:'status',
    views:'',actions:'status-console status-home status-settings status-new status-entry status-back status-remove'},
];

const routes=new Map(),commands=new Map();
for(const group of groups){
  for(const k of group.views.split(' '))if(k)routes.set(k,group);
  for(const k of group.actions.split(' '))if(k)commands.set(k,group);
}
export const screen=route=>routes.get(route);
export const handler=action=>commands.get(action);
