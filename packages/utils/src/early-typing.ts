/**
 * What a person types before the page is live is told to the page once it is (Phase 4, rounds 6 and 8).
 *
 * The page is drawn by the server first and becomes live when its scripts have loaded. On a slow phone a person can
 * start typing before that. The browser keeps the letters in the box, but the page never heard them: a part that
 * follows a field (the staff form's "send the welcome email" button follows the work email; the WhatsApp tick follows
 * the phone; the make list follows the vehicle type) still shows its starting state, and the page's next redraw puts
 * a field it keeps itself back to that starting state (the make and model emptied, the vehicle type back to
 * Passenger, a tick undone).
 *
 * This script runs in <head>, before anything else. It notes each form field typed into, ticked or changed while that
 * field is not yet live, and from then on every field the person touches until it is done, and keeps following each
 * one, every letter. About 200 ms after the fields have become live it looks at what the page holds. A field the
 * page keeps itself (`value`, `checked`) that does not hold what was typed is told, the same way a keystroke would: the page's own change handler runs. A field the page
 * does not keep but listens to is told once, so its handler runs. A field the page neither keeps nor listens to (the
 * form reads it when sent) is left alone. The fields are told in the order the person first touched them, as if they
 * had typed them again: the page may change one field when it hears another (a new vehicle type empties the make; a
 * new make empties the model), so the result is what the page would have made of the same typing; that is also why
 * a field typed into after the page went live, but before the script told the earlier ones, is noted: telling the
 * vehicle type chosen before would otherwise empty the model typed after it. Then it lets go.
 *
 * Before the person's next key, tap or choice on the live page lands, the script tells the page what was typed
 * before, so the page hears everything in the order it was done: a new vehicle type chosen then empties the make and
 * model, as the page intends, and a key typed then lands after what was typed before it. What the person ticks or
 * chooses then goes to the page as it is; the script only checks that field again a moment later. A field the page keeps
 * itself is told again on the next check if the page did not take it (on a slow phone the page can mark a field as
 * its own a moment before it starts listening). The caret stays where the person left it.
 *
 * It does nothing at all when nobody types before the page is live: it starts no timer and sends no event, and what
 * is typed once the page is live is not noted. It stops for good once it has let go of every field.
 * A field that never becomes live (the page went elsewhere) is dropped after 20 seconds.
 *
 * A password is never copied: the script only notes that a password box was typed into, and tells the page what the
 * box itself holds at that moment. Nothing is logged. (The page's first redraw empties a box whose value the page
 * keeps itself, so the staff sign-in leaves its password box to itself and reads it when sent; see PasswordField.)
 *
 * Round 8: the script used to stop following a field the moment the page took it over and told the value it had
 * noted then, which removed letters typed in the 200 to 400 ms between ("Early messa…ody"), even in a box the page did
 * not need to be told about.
 *
 * How "live" is seen: the page library marks a field it has taken over with its own properties (`__reactProps$…`),
 * which also say whether the page keeps the field's value and listens to it (`onChange`). The script only reads them;
 * it changes nothing in the library.
 *
 * Plain ES5 in a string: it is put in each app's boot <script>, whose hash the Content-Security-Policy allows.
 */
export const EARLY_TYPING_SCRIPT = `(function(){try{
var w=window,d=document,list=[],count=0,timer=0,started=0,telling=false;
function props(el){var ks=Object.keys(el);for(var i=0;i<ks.length;i++){if(ks[i].indexOf('__reactProps$')===0)return el[ks[i]]||{};}return null;}
function live(el){return props(el)!==null;}
function field(t){return t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.tagName==='SELECT');}
function tickable(t){return t.type==='checkbox'||t.type==='radio';}
function secret(t){return t.type==='password';}
function now(t){return tickable(t)?t.checked:t.value;}
function find(t){for(var i=0;i<list.length;i++){if(list[i].el===t)return list[i];}return null;}
function held(el){var p=props(el)||{};return tickable(el)?p.checked!==undefined:(p.value!==undefined&&p.value!==null);}
function agrees(el,v){var p=props(el)||{};return tickable(el)?!!p.checked===v:String(p.value)===v;}
function hears(el){for(var n=el;n&&n!==d;n=n.parentElement){var p=props(n);if(p&&(p.onChange||p.onInput||(tickable(el)&&p.onClick)))return true;}return false;}
function note(e){var t=e.target;if(telling||!field(t))return;var f=find(t);
 if(!f){if(started<0||(live(t)&&!timer))return;f={el:t,seen:0,n:++count};list.push(f);}
 f.v=secret(t)?null:now(t);
 if(!timer){started=started||Date.now();timer=setInterval(tick,100);}}
function tell(f){var el=f.el,was=secret(el)?el.value:f.v;
 if(held(el)?agrees(el,was):!hears(el))return;
 if(el.type==='radio'&&!was)return;
 telling=true;try{
 if(tickable(el)){el.checked=!was;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked').set.call(el,was);el.dispatchEvent(new Event('click',{bubbles:true}));return;}
 var P=el.tagName==='TEXTAREA'?HTMLTextAreaElement:el.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;
 el.value=was===''?' ':'';Object.getOwnPropertyDescriptor(P.prototype,'value').set.call(el,was);
 el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
 }finally{telling=false;}
}
function settle(mine){var keep=[],i,f,on=d.activeElement,v=null,a=null,b=null;
 try{v=on.value;a=on.selectionStart;b=on.selectionEnd;}catch(x){}
 for(i=0;i<list.length;i++){f=list[i];if(!f.el.isConnected)continue;if(!live(f.el)||f.el===mine){f.seen=0;keep.push(f);continue;}try{tell(f);}catch(x){}
  if(held(f.el)&&!agrees(f.el,f.el.value))keep.push(f);}
 if(a!==null&&b!==null&&on.value===v){try{on.setSelectionRange(a,b);}catch(x){}}
 list=keep;if(!list.length)stop();}
function stop(){clearInterval(timer);timer=0;list=[];started=-1;}
function tick(){var due=false,i;
 for(i=0;i<list.length;i++){if(live(list[i].el)){if(++list[i].seen>=2)due=true;}}
 if(due)settle();
 if(timer&&Date.now()-started>20000)stop();}
function act(e){var t=e.target,i;if(telling||!timer||!field(t)||!live(t))return;
 for(i=0;i<list.length;i++){if(live(list[i].el)){settle(e.type==='click'||e.type==='change'?t:null);return;}}}
d.addEventListener('input',note,true);d.addEventListener('change',note,true);
d.addEventListener('keydown',act,true);d.addEventListener('beforeinput',act,true);d.addEventListener('click',act,true);d.addEventListener('change',act,true);
w.__ejoEarlyTyping=function(){return list.length;};
}catch(e){}})();`;
