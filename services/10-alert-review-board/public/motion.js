let conserve=false
function reveal(element,frames){
  if(!element||conserve||matchMedia('(prefers-reduced-motion: reduce)').matches)return
  const animation=element.animate(frames,{duration:360,easing:'cubic-bezier(.16,.72,.3,1)'})
  let last,slow=0
  function monitor(now){
    if(animation.playState!=='running')return
    slow=last&&now-last>1000/30?slow+1:0
    if(slow>=2){animation.finish();conserve=true;return}
    last=now
    requestAnimationFrame(monitor)
  }
  requestAnimationFrame(monitor)
}
