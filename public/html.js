class Markup { constructor(value) {this.value=value;} toString(){return this.value;} }
export function escape(s) {
  if (s instanceof Markup) return s.value;
  if (s==null || s===false) return '';
  if (Array.isArray(s)) return s.map(escape).join('');
  return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
// Dynamic strings, including all upstream and user data, are escaped by default.
export function h(parts,...vars) {
  return new Markup(parts.reduce((text,s,i)=>text+(i>0?escape(vars[i-1]):'')+s,''));
}
