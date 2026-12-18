import { statusLabel, tr } from "./terminal-flow.js";

// Time only moves the weave. State, stopping, handoff and return markers
// come from the session/task records, never from a simulated percentage.
export function paintLoom(item,time) {
  const {canvas,rows,compact,focus}=item;
  const w=canvas.clientWidth,h=canvas.clientHeight,d=Math.min(devicePixelRatio||1,2);
  if(!w||!h)return;
  if(canvas.width!==Math.round(w*d)||canvas.height!==Math.round(h*d)){
    canvas.width=Math.round(w*d);canvas.height=Math.round(h*d);
  }
  const ctx=canvas.getContext("2d");
  ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,w,h);
  const dark=document.body.classList.contains("dark");
  const colors=dark?["#63ceab","#f8af75","#95bcf3","#c8abd9","#d7c770"]:["#00694f","#ad541e","#325f90","#825481","#887326"];
  const ink=dark?"#e2ecdf":"#1b2b22",paper=dark?"#1c241e":"#f8f7f0";
  const limit=focus?5:w<460?2:w<730?3:5;
  const order=[...rows].sort((a,b)=>Number(["completed","idle"].includes(a.status))-Number(["completed","idle"].includes(b.status)));
  const list=order.slice(0,limit);
  const fold=focus&&item.returned>0&&w>195;
  const mid=h/2,pi=Math.PI,len=w-24-(fold?Math.min(114,w*.15):0),X=u=>12+len*u;
  const slots=Math.ceil(list.length/2);
  const size=Math.max(11,Math.min(focus?16:14,h*.115,w/(slots*11)));
  const A=Math.max(5,Math.min(h*.24,h*.5-size-7));
  const circle=(x,y,r,fill,border)=>{
    ctx.beginPath();ctx.arc(x,y,r,0,2*pi);ctx.fillStyle=fill;ctx.fill();
    if(border){ctx.lineWidth=1.4;ctx.strokeStyle=border;ctx.stroke()}
  };
  const labels=[];
  for(let i=0;i<list.length;i++){
    const row=list[i],wait=row.status==="waiting"||item.mainOnly&&item.warning;
    const done=row.status==="completed",error=["failed","cancelled"].includes(row.status);
    const move=!wait&&!done&&!error&&row.status==="running";
    const v=move?time:0,dir=i%2?1:-1;
    const color=error?(dark?"#ff9990":"#b03424"):wait?colors[1]:colors[Math.max(0,row.index-1)%colors.length];
    const depth=done?.48:error?.3:1;
    const count=compact?3:focus?8:6,N=128;
    const y=[],width=[];
    for(let j=0;j<=N;j++){
      const u=j/N,s=Math.sin(pi*u);
      const base=list.length===1?.68*Math.sin(3*pi*u):
        list.length===2?dir*(.39+.81*Math.sin(pi*3.1*u+(i?.96:-.24))):
        [ -.38-.81*Math.cos((u-.245)*pi*3.26), .42+.71*Math.cos((u-.34)*pi*4.2),
          -.15-.86*Math.cos((u-.765)*pi*2.35), .39+.5*Math.cos(5*pi*u),-.31+.51*Math.cos(5*pi*u)][i];
      const wave=.15*Math.sin(u*14-v*1.14+i*2.08)+.07*Math.cos(23*u-v*.7+i);
      y.push(mid+A*depth*Math.pow(s,.83)*(base+wave));
      width.push(A*depth*s*(.25*Math.cos(u*11-v*.58+i*2)+.06*Math.sin(u*14+v*.42)));
    }
    for(let f=-count;f<=count;f++){
      ctx.beginPath();
      for(let j=0;j<=N;j++)ctx.lineTo(X(j/N),y[j]+width[j]*f/count);
      ctx.strokeStyle=color;ctx.lineWidth=f===0?1.62:.85;ctx.globalAlpha=f===0?.97:.56;ctx.stroke();
    }
    ctx.globalAlpha=1;
    const u=done?.95:move?(v*.157+.27*i)%1:wait?.46:.63;
    const px=X(u),py=y[Math.round(u*N)];
    labels.push(()=>{
      if(move||wait||done||error){
        circle(px,py,move?4.6:7,wait?paper:color,wait?color:paper);
        if(!move){
          ctx.fillStyle=wait?color:paper;ctx.font="bold 11px system-ui";ctx.textAlign="center";
          ctx.textBaseline="middle";ctx.fillText(wait?"Ⅱ":done?"✓":"!",px,py);
        }
      }
      if(compact||h<83||w<188)return;
      const subCount=i%2?Math.floor(list.length/2):slots;
      const a=(Math.floor(i/2)+.5)/subCount,x=X(a),z=y[Math.round(a*N)];
      const top=mid+dir*(mid-size*.83-4);
      ctx.strokeStyle=color;ctx.lineWidth=.75;ctx.beginPath();ctx.moveTo(x,z);ctx.lineTo(x,top-dir*size*.78);ctx.stroke();
      circle(x,z,2.7,color,paper);
      const suffix=wait?tr("待确认","Waiting"):done?tr("已回传","Returned"):error?statusLabel(row.status):row.text;
      const label=row.name+" · "+String(suffix||statusLabel(row.status)).replace(/\s+/g," ").slice(0,40);
      ctx.font="bold "+size+"px Consolas, Microsoft YaHei, monospace";
      ctx.textAlign="center";ctx.textBaseline="middle";
      let short=label;
      const max=len/subCount-12;
      while(short.length>2&&ctx.measureText(short+"…").width>max)short=short.slice(0,-1);
      const text=short+(short===label?"":"…");
      ctx.lineWidth=3;ctx.strokeStyle=paper;ctx.strokeText(text,x,top);ctx.fillStyle=color;ctx.fillText(text,x,top);
    });
  }
  labels.forEach(f=>f());
  if(fold){
    // One short return bundle at the output, independent of the live lane count.
    const count=Math.min(item.returned,7), x=X(1), end=w-14;
    const progress=item.idle||item.still?1:Math.min(1,Math.max(0,(time-item.foldAt)/.65));
    const start=x-(1-progress)**3*Math.min(len*.38,240);
    const accent=colors[0];
    for(let i=0;i<count;i++){
      const dy=(i-(count-1)/2)*Math.min(12,h*.04);
      ctx.beginPath();ctx.moveTo(start,mid);
      ctx.bezierCurveTo(start+(end-start)*.35,mid+dy,end-24,mid+dy,end,mid);
      ctx.lineWidth=1.4;ctx.strokeStyle=accent;ctx.globalAlpha=.62;ctx.stroke();
    }
    ctx.globalAlpha=1;
    circle(end,mid,9,accent,paper);
    ctx.fillStyle=paper;ctx.textAlign="center";ctx.textBaseline="middle";ctx.font="bold 12px system-ui";
    ctx.fillText("✓",end,mid);
  }
  circle(12,mid,5,paper,ink);
  circle(X(1),mid,5,rows.every(r=>r.status==="completed")?colors[0]:paper,ink);
  if(rows.length>limit&&!compact){
    ctx.fillStyle=ink;ctx.font="bold 13px Consolas";ctx.textAlign="right";ctx.fillText("+"+(rows.length-limit),w-8,h-13);
  }
}
