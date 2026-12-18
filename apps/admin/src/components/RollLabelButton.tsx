// FILE: admin/src/components/RollLabelButton.tsx
// Prints a roll label with a Code 39 barcode of the roll number (any handheld scanner reads Code 39).
// Works offline: no library, the barcode is drawn as SVG.
const CODE39: Record<string, string> = {
  '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn',
  A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn', F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
  K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn', P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn',
  U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn', Z: 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn',
};

/** Bar / space widths (1 = narrow, 3 = wide) for "*TEXT*". */
function code39Modules(text: string): string {
  const clean = text.toUpperCase().replace(/[^0-9A-Z\-. ]/g, '-');
  const chars = `*${clean}*`.split('');
  let out = '';
  chars.forEach((ch, ci) => {
    CODE39[ch].split('').forEach((w, i) => { out += (i % 2 === 0 ? '1' : '0').repeat(w === 'w' ? 3 : 1); });
    if (ci < chars.length - 1) out += '0';
  });
  return out;
}

function barcodeSvg(text: string, height = 46, module = 1.6): string {
  const bits = code39Modules(text);
  let x = 0; let rects = '';
  for (let i = 0; i < bits.length;) {
    let j = i; while (j < bits.length && bits[j] === bits[i]) j += 1;
    if (bits[i] === '1') rects += `<rect x="${(x * module).toFixed(2)}" y="0" width="${((j - i) * module).toFixed(2)}" height="${height}" fill="#000"/>`;
    x += j - i; i = j;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${(x * module).toFixed(0)}" height="${height}" viewBox="0 0 ${(x * module).toFixed(2)} ${height}">${rects}</svg>`;
}

const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function RollLabelButton({ roll }: { roll: Record<string, unknown> }) {
  if (String(roll.id ?? '').startsWith('demo-') || !roll.roll_number) return null;
  function print() {
    const w = window.open('', '_blank', 'width=420,height=360');
    if (!w) { window.alert('Allow pop-ups to print the label.'); return; }
    const no = String(roll.roll_number);
    w.document.write(`<!doctype html><html><head><title>Label ${esc(no)}</title><style>
      @page{size:75mm 50mm;margin:3mm}body{font-family:Arial,sans-serif;margin:0;padding:6px;width:70mm}
      .no{font-size:15px;font-weight:700;letter-spacing:1px;text-align:center;margin-top:3px}.row{font-size:11px;display:flex;justify-content:space-between;margin-top:2px}
      .bc{text-align:center;overflow:hidden}.bc svg{max-width:100%;height:auto}</style></head><body>
      <div class="row"><strong>${esc(roll.product_code ?? '')}</strong><span>${esc(roll.fabric_type ?? '')}</span></div>
      <div class="bc">${barcodeSvg(no)}</div><div class="no">${esc(no)}</div>
      <div class="row"><span>Colour: ${esc(roll.colour ?? '-')}</span><span>Lot: ${esc(roll.lot_number ?? '-')}</span></div>
      <div class="row"><span>Length: ${esc(roll.length_meters ?? '-')} m</span><span>Loc: ${esc(roll.warehouse_location ?? '-')}</span></div>
      <script>window.onload=function(){window.print();}${'</scr' + 'ipt>'}</body></html>`);
    w.document.close();
  }
  return <button type="button" className="rl-btn" onClick={print} title="Print a roll label with barcode">Label</button>;
}