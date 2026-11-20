const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const fill=require('./V153-Engine/src/preview-name-fill');
function cell(text=''){return {tagName:'TD',textContent:text,children:[],style:{setProperty(){}},getBoundingClientRect(){return {width:120}},contains(n){return this===n},closest(){return this.row},appendChild(n){this.textContent+=n.textContent}}}
const labels=['নামের প্রথম অংশ (বাংলা):','নামের শেষ অংশ বাংলায়','নামের প্রথম অংশ ইংরেজি','নামের শেষ অংশ ইংরেজিতে'];
const rows=labels.map(l=>{const a=cell(l),b=cell();const row={children:[a,b]};a.row=b.row=row;return row});
global.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>rows.flatMap(r=>r.children),createElement:()=>({style:{},setAttribute(){},textContent:''})};
let r=fill({firstNameBn:'আব্দুর',lastNameBn:'রহমান',firstNameEn:'ABDUR',lastNameEn:'RAHMAN'});
assert.equal(r.filled.length,4);assert.equal(rows[0].children[1].textContent,'আব্দুর');
r=fill({firstNameBn:'ভিন্ন',lastNameBn:'ভিন্ন',firstNameEn:'OTHER',lastNameEn:'OTHER'});assert.equal(r.alreadyFilled.length,4);assert.equal(rows[0].children[1].textContent,'আব্দুর');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'v325-'));
try{fs.copyFileSync('runtime_config.js',path.join(tmp,'runtime_config.js'));cp.execFileSync(process.execPath,['-e',"const r=require('./runtime_config');r.save({OFFICES:{TEST:{id:'TEST',name:'অফিস',number:'01700000000'}},AUTO_OFFICE_ROUTING_SOURCES:[{sourceId:'test',defaultOfficeId:'TEST'}],OTHER:{keep:1}})"],{cwd:tmp});
 const read=()=>JSON.parse(cp.execFileSync(process.execPath,['-e',"process.stdout.write(JSON.stringify(require('./runtime_config').load()))"],{cwd:tmp,stdio:['ignore','pipe','ignore']}).toString());
 assert.equal(read().OFFICES.TEST.name,'অফিস');assert.equal(read().OTHER.keep,1);fs.writeFileSync(path.join(tmp,'runtime-overrides.json'),'broken');assert.equal(read().OFFICES.TEST.number,'01700000000');
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
const source=fs.readFileSync('V153-Engine/src/index.js','utf8');assert(!/await addApplicantNameHeader/.test(source));assert(source.includes('✅ ফরম্যাট নেওয়া হয়েছে। Document পাঠান।'));console.log('PASS: four blank name cells, existing values preserved, restart/settings/backup, short messages, no top header');
