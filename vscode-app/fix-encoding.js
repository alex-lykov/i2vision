const fs = require('fs');
const p = 'src/providers/3dllm/ThreeDLlmProvider.ts';
let t = fs.readFileSync(p, 'utf8');
if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
t = t.split(String.fromCharCode(0xE2, 0x20AC, 0x201D)).join(String.fromCharCode(0x2014));
t = t.split(String.fromCharCode(0xE2, 0x20AC, 0x201C)).join(String.fromCharCode(0x2013));
t = t.split(String.fromCharCode(0xE2, 0x20AC, 0x2122)).join(String.fromCharCode(0x2019));
fs.writeFileSync(p, t, 'utf8');
console.log('BOMgone', t.charCodeAt(0) !== 0xFEFF);