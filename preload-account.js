'use strict';
const {ipcRenderer}=require('electron');

window.addEventListener('DOMContentLoaded',()=>{
  const field=document.querySelector('#manage');
  const repeat=document.querySelector('#repeat');
  const confirm=document.querySelector('#confirm');
  let sent=false;
  function finish(event,cancel) {
    if (sent || !event.isTrusted || event.isComposing || event.repeat) return;
    if (!cancel && (!navigator.userActivation.isActive || !/^[\x21-\x7e]{1,512}$/.test(field.value))) return;
    event.preventDefault();
    sent=true;
    const key=cancel ? null : field.value;
    field.value='';
    confirm.disabled=true;
    ipcRenderer.send('todo-now:account-confirm',key,repeat.checked);
  }
  document.addEventListener('keydown',event=>{
    if (event.key==='Escape') finish(event,true);
  });
  field.oninput=()=>{
    confirm.disabled=!/^[\x21-\x7e]{1,512}$/.test(field.value);
    document.querySelector('#invalid').hidden=!confirm.disabled || !field.value;
  };
  repeat.onchange=()=>{ confirm.textContent=repeat.checked ? '开始定时查询' : '查询一次'; };
  document.querySelector('#cancel').onclick=e=>finish(e,true);
  confirm.onclick=e=>finish(e,false);
  field.focus();
});
