import {check,choice,flag,integer,list,record,str} from './lib.js';

export const arkPath='/contents/generations/tasks';
export const videoPaths=['/v1/video/tasks','/api/v3'+arkPath,'/v1'+arkPath];
export const jobSchema=`
CREATE TABLE IF NOT EXISTS video_tasks (
  id TEXT PRIMARY KEY, request TEXT NOT NULL UNIQUE REFERENCES requests(id),
  phase TEXT NOT NULL, epoch INTEGER NOT NULL, origin TEXT NOT NULL,
  spec TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, next INTEGER,
  failures INTEGER NOT NULL DEFAULT 0, data TEXT, detail TEXT, expires INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS video_due ON video_tasks(next) WHERE next IS NOT NULL;
CREATE INDEX IF NOT EXISTS video_expiry ON video_tasks(expires) WHERE expires IS NOT NULL;
CREATE INDEX IF NOT EXISTS video_created ON video_tasks(created DESC);
`;
const fields=new Set(['model','content','duration','resolution','ratio','seed','generate_audio','watermark','return_last_frame','camera_fixed','execution_expires_after','safety_identifier']);
const roles=['first_frame','last_frame','reference_image','reference_video','reference_audio'];
function subset(value,allowed){
  check(Object.keys(record(value)).every(k=>allowed.has(k)),'视频请求含未支持的字段。请移除异步回调、额外计费工具、草稿或其他扩展参数。');
}
export function videoInput(body){
  subset(body,fields);
  const contents=list(body.content,25,'输入内容');
  check(contents.length,'视频任务需要输入内容');
  let text=0;
  for(const part of contents){
    const type=choice(record(part).type,['text','image_url','video_url','audio_url'],'视频输入类型');
    if(type==='text'){
      subset(part,new Set(['type','text']));
      const content=str(part.text?.replace?.(/[\t\n\r]/g,' '),'视频提示词',20000);
      check(!/--\s*[a-zA-Z]/.test(content),'请在独立字段中设置视频规格，不支持提示词末尾参数');
      check(!text++,'请将视频提示词合并为一个文本字段');
    }else{
      subset(part,new Set(['type',type,'role']));
      if(part.role!=null)choice(part.role,roles,'素材用途');
      subset(part[type],new Set(['url']));
      const raw=str(part[type].url,'参考素材链接',4096);
      let url;try{url=new URL(raw);}catch{}
      check(url?.protocol==='https:'&&!url.username&&!url.password,'参考素材需提供 HTTPS 链接');
    }
  }
  integer(body.duration,'视频时长（秒）',4,30);
  choice(body.resolution,['480p','720p','1080p','4k'],'视频分辨率');
  check(typeof body.generate_audio==='boolean','请明确指定 generate_audio 是否生成声音');
  for(const f of ['camera_fixed','return_last_frame','watermark'])if(body[f]!=null)flag(body[f]);
  if(body.seed!=null)integer(body.seed,'随机种子',-1,4294967295);
  if(body.ratio!=null)choice(body.ratio,['16:9','4:3','1:1','3:4','9:16','21:9','adaptive'],'画幅比例');
  if(body.execution_expires_after!=null)integer(body.execution_expires_after,'执行时限',3600,172800);
  if(body.safety_identifier!=null)str(body.safety_identifier,'安全标识',64);
}
export function taskId(data){
  check(data&&!data.error&&typeof data.id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,191}$/.test(data.id),'无法确认上游任务编号','invalid_task',502);
  return data.id;
}
export const videoSpec=({duration,resolution,generate_audio})=>({duration,resolution,generate_audio});
export function resultSummary(data) {
  const content={};
  for(const key of ['video_url','last_frame_url']){
    const raw=data.content?.[key];
    if(typeof raw!=='string'||raw.length>8192)continue;
    let url;try{url=new URL(raw);}catch{}
    if(url?.protocol==='https:'&&!url.username&&!url.password)content[key]=url.href;
  }
  const out={content};
  for(const key of ['duration','seed','frames','framespersecond'])if(Number.isSafeInteger(data[key]))out[key]=data[key];
  if(typeof data.generate_audio==='boolean')out.generate_audio=data.generate_audio;
  if(typeof data.resolution==='string'&&/^(480p|720p|1080p|4k)$/.test(data.resolution))out.resolution=data.resolution;
  if(typeof data.ratio==='string'&&/^\d{1,2}:\d{1,2}$/.test(data.ratio))out.ratio=data.ratio;
  const usage={};
  for(const k of ['completion_tokens','total_tokens'])if(Number.isSafeInteger(data.usage?.[k])&&data.usage[k]>=0)usage[k]=data.usage[k];
  if(Object.keys(usage).length)out.usage=usage;
  return out;
}
