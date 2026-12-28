type QrModule = {
  default: (
    size: number,
    level: 'M',
  ) => { addData: (text: string) => void; make: () => void; createDataURL: (scale: number) => string }
}
export async function localQr(uri: string) {
  const path = '/qrcode.js?v=2.0.4'
  const { default: make } = (await import(path)) as QrModule
  const qr = make(0, 'M')
  qr.addData(uri)
  qr.make()
  return qr.createDataURL(4)
}
