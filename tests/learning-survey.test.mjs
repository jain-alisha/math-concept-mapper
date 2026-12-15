import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
const turn=()=>new Promise(r=>setTimeout(r,0));
function fixture(api={}) {
  const dom=new JSDOM('<main></main>',{url:'https://spanmath.org/student',runScripts:'outside-only'});
  const w=dom.window;w.SpanAuth=api;
  w.eval(fs.readFileSync('static/learning-survey.js','utf8'));
  return {dom,w,d:w.document,host:w.document.querySelector('main'),survey:w.SpanLearningSurvey};
}
const row=(id,phase,n,extra={})=>({student_id:id,phase,explain:n,connect:n,apply:n,survey_version:1,...extra});
test('paired means use the same students and preserve negative change; unmatched entries do not bias it',()=>{
  const {dom,survey}=fixture();
  const result=survey.summarize([row('a','before',4),row('a','after',2),row('b','before',1),row('c','after',4),row('x','after',0)]);
  assert.equal(result.before,2);assert.equal(result.after,2);assert.equal(result.paired,1);
  assert.equal(result.metrics[0].before,4);assert.equal(result.metrics[0].after,2);assert.equal(result.metrics[0].change,-2);
  assert.equal(survey.summarize([row('a','after',3)]).metrics[0].change,null);
  dom.window.close();
});
test('student must select all three answers; failed save preserves them and retry succeeds',async()=>{
  let fail=true,answers,rows=[];
  const {dom,w,host,survey}=fixture({listLearningSurveys:async()=>rows,submitLearningSurvey:async(id,phase,value)=>{
    answers={id,phase,...value};if(fail)throw Error('network');rows=[{id:'r',phase,...value}];
  }});
  await survey.renderStudent(host,{id:'activity'});
  [...host.querySelectorAll('button')].find(b=>b.textContent==='Before activity').click();
  const form=host.querySelector('form');assert.equal(form.querySelectorAll(':checked').length,0);assert.equal(form.checkValidity(),false);
  form.querySelectorAll('fieldset').forEach(f=>{f.querySelector('input[value="3"]').checked=true});
  form.dispatchEvent(new w.Event('submit',{cancelable:true}));await turn();
  assert.equal(answers.explain,3);assert.equal(answers.phase,'before');assert.equal(answers.reflection,'');
  assert.equal(form.querySelectorAll(':checked').length,3);assert.match(host.textContent,/not saved/);
  fail=false;form.dispatchEvent(new w.Event('submit',{cancelable:true}));await turn();await turn();
  assert.match(host.textContent,/Thank you/);assert.match(host.textContent,/Before check-in saved/);
  assert.ok(![...host.querySelectorAll('button')].some(b=>b.textContent==='Before activity'));
  dom.window.close();
});
test('after-only form explains missing baseline and can save and delete without any network in demo mode',async()=>{
  const {dom,host,survey}=fixture(new Proxy({}, {get(){throw Error('Demo must not use network')}}));
  await survey.renderStudent(host,{id:'sample'},true);
  [...host.querySelectorAll('button')].find(b=>b.textContent==='After activity').click();
  assert.match(host.textContent,/No before check-in/);assert.equal(host.querySelector('textarea').maxLength,240);
  const form=host.querySelector('form');form.querySelectorAll('fieldset').forEach(f=>{f.querySelector('input').checked=true});
  host.querySelector('textarea').value='<img src=x onerror=alert(1)>';
  form.dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await turn();await turn();
  assert.equal(host.querySelector('img'),null);assert.match(host.textContent,/<img/);
  [...host.querySelectorAll('button')].find(b=>b.textContent==='Delete this response').click();await turn();await turn();
  assert.ok([...host.querySelectorAll('button')].some(b=>b.textContent==='Before activity'));
  dom.window.close();
});
test('teacher shows paired denominators, safe reflections and hides writing for projection',async()=>{
  const rows=[row('a','before',1),row('a','after',3,{reflection:'<script>bad()</script>'}),row('b','after',4)];
  const {dom,host,survey}=fixture({listLearningSurveys:async()=>rows});
  await survey.renderTeacher(host,{id:'a',name:'Fractions'},5);
  assert.match(host.textContent,/1 before · 2 after · 1 matched pairs · 5 students/);
  assert.match(host.textContent,/self|students’ ratings/);assert.equal(host.querySelectorAll('tbody tr').length,3);
  assert.match(host.textContent,/\+2.00/);assert.equal(host.querySelector('script'),null);
  assert.match(host.querySelector('details').textContent,/<script>/);
  await survey.renderTeacher(host,{id:'a',name:'Fractions'},5,{anonymous:true});
  assert.equal(host.querySelector('details'),null);assert.equal(host.querySelectorAll('tbody tr').length,3);
  dom.window.close();
});
test('an old activity request cannot replace the new activity summary',async()=>{
  let finish;
  const {dom,host,survey}=fixture({listLearningSurveys:id=>id==='old'?new Promise(r=>finish=r):Promise.resolve([])});
  const old=survey.renderTeacher(host,{id:'old',name:'Old'},3);
  await survey.renderTeacher(host,{id:'new',name:'New'},3);
  finish([row('a','before',1),row('a','after',4)]);await old;
  assert.match(host.textContent,/New/);assert.doesNotMatch(host.textContent,/Old|\+3.00/);
  dom.window.close();
});
test('loading errors offer a retry and do not invent empty results',async()=>{
  let fail=true;
  const {dom,host,survey}=fixture({listLearningSurveys:async()=>{if(fail)throw Error('missing table');return [];}});
  await survey.renderTeacher(host,{id:'a',name:'A'},2);
  assert.match(host.textContent,/could not load/);assert.doesNotMatch(host.textContent,/No responses yet/);
  fail=false;host.querySelector('button').click();await turn();assert.match(host.textContent,/No responses yet/);
  dom.window.close();
});
test('dashboard integration mounts demo check-ins, deep links open activities and teacher activity selection scopes results',async()=>{
  const {dom,w,d,survey}=fixture();
  const evalFile=name=>w.eval(fs.readFileSync('static/'+name,'utf8'));
  d.addEventListener=()=>{};
  w.location.hash='#learning-activity-sample-a';
  w.SpanDemo={activities:[{id:'sample-a',class_id:'sample-class',name:'Fractions'}]};
  evalFile('student.js');
  w.eval("renderClassList(document.querySelector('main'),[{id:'sample-class',name:'My class'}])");
  await turn();await turn();
  assert.ok([...d.querySelectorAll('button')].some(b=>b.textContent==='Before activity'));
  assert.equal(d.querySelector('.class-activities-list').style.display,'block');
  d.body.innerHTML='<header></header><main></main>';
  evalFile('dashboard.js');
  w.eval("renderClassDashboard(document.querySelector('main'),{id:'sample-class'},[],[],[],{},m=>'/map/'+m.id,async()=>{},document.querySelector('header'),'My class',{list:async()=>[{id:'sample-a',name:'Fractions'}]})");
  await turn();
  const select=d.querySelector('[aria-label="Activity filter"]');
  select.value='sample-a';select.dispatchEvent(new w.Event('change'));
  await turn();
  assert.match(d.querySelector('.learning-survey').textContent,/3 matched pairs/);
  assert.match(d.querySelector('.learning-survey').textContent,/Sample responses/);
  dom.window.close();
});
