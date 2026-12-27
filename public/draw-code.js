// Sensitive URLs only enter the bundled QR encoder, never a remote image service.
import qr from './qrcode.js';
export function drawCode(canvas,value) {
  if(!canvas?.isConnected)return;
  const matrix=qr(0,'M');
  matrix.addData(value,'Byte');
  matrix.make();
  const size=matrix.getModuleCount();
  canvas.width=canvas.height=(size+8)*6;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle='#000';
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    if(matrix.isDark(y,x))ctx.fillRect((x+4)*6,(y+4)*6,6,6);
  }
}
