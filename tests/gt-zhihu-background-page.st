"Exercise the real headed Chrome with an empty, disposable profile and local documents."
| dir first second borrowed source script item unsupported marker visibility pid targets pageCount remaining |
dir := FileLocator temp / ('loom-zhihu-desktop-test-', UUID new asString).
dir ensureCreateDirectory.
first := LMZhihuBackgroundPage new.
second := LMZhihuBackgroundPage new.
borrowed := LMZhihuBackgroundPage new.
unsupported := LMZhihuBackgroundPage newAnonymousSubclass.
unsupported compile:'supportsBackgroundTabs ^ false'.
pageCount := [:page | ((page command:'Target.getTargets' params:Dictionary new session:nil) at:'targetInfos')
 count:[:t | (t at:'type')='page']].
[
 first open:'about:blank' profile:dir root:ExperimentRoot.
 pid := first instVarNamed:#privateBrowserPid.
 self assert:pid isInteger.
 self assert:(LMPlatformTools powerShellJSON:('((Get-Process -Id ',pid asString,').MainWindowHandle -eq [IntPtr]::Zero) | ConvertTo-Json') timeout:10).
 first evaluate:'document.title="keep"; document.body.innerHTML="<input autofocus>"'.
 visibility := first evaluate:'document.visibilityState'.
 first evaluate:'window.visibilityChanges=0;document.addEventListener("visibilitychange",()=>visibilityChanges++)'.
 targets := pageCount value:first.

 "Borrow the same process under the exact rules used for an existing interactive browser."
 marker := dir / 'LoomBackgroundBrowser.json'.
 marker renameTo:'saved.json'.
 self assert:([unsupported new open:'about:blank' profile:dir root:ExperimentRoot. false] on:Error do:[:e |
  e messageText includesSubstring:'不支持后台阅读页']).
 self assert:(pageCount value:first)=targets description:'Target count changed after cleanup'.
 borrowed open:'about:blank' profile:dir root:ExperimentRoot.
 self assert:(borrowed instVarNamed:#privateBrowserPid) isNil.
 self assert:(borrowed evaluate:'innerWidth > 0 && innerHeight > 0').
 borrowed evaluate:'window.painted=false;requestAnimationFrame(()=>window.painted=true)'.
 borrowed paintBackgroundPage.
 100 timesRepeat:[(borrowed evaluate:'window.painted') ifFalse:[(Delay forMilliseconds:10) wait]].
 self assert:(borrowed evaluate:'window.painted') description:'Background lazy-render callbacks were suspended'.
 borrowed evaluate:'document.body.innerHTML="<button>expand</button><main style=height:3000px></main>"; document.querySelector("button").onclick=e=>{if(e.isTrusted)document.title="expanded"}'.
 self assert:(borrowed click:'button') description:'Background button was not hittable'.
 borrowed evaluate:'scrollTo(0,500)'.
 self assert:(borrowed evaluate:'document.title==="expanded" && scrollY>0') description:'Background click or scroll did not reach the DOM'.
 "Run the normal candidate and expand/read selectors on a local recommendation card."
 borrowed evaluate:'document.body.innerHTML=`<div class="Topstory"><div class="TopstoryItem"><div class="AnswerItem">
  <h2 class="ContentItem-title"><a href="https://www.zhihu.com/question/1/answer/42">测试标题</a></h2>
  <div class="RichContent is-collapsed"><div class="RichContent-inner">摘要</div><button>阅读全文</button></div>
  </div></div></div>`; document.querySelector("button").onclick=e=>{if(e.isTrusted){
   document.querySelector(".RichContent").classList.remove("is-collapsed");
   document.querySelector(".RichContent-inner").textContent="本地测试推荐的完整正文";
   e.target.remove()}}'.
 source := LMZhihuRecommendationSource new root:ExperimentRoot session:#zhihu; yourself.
 script := (ExperimentRoot / 'src' / 'runtime' / 'zhihu-recommendations-page.js') contents.
 source instVarNamed:#started put:true; instVarNamed:#backgroundPage put:borrowed;
  instVarNamed:#pageScript put:('request=>{const location=new URL("https://www.zhihu.com/");return (',script,')(request)}').
 item := source enqueueCurrentCards ifTrue:[source nextCandidate].
 self assert:(item at:'id')='answer-42'.
 self assert:(source read:item)='本地测试推荐的完整正文'.
 self assert:(first evaluate:'document.title')='keep'.
 self assert:(first evaluate:'document.visibilityState')=visibility description:'Reading changed the visible tab'.
 borrowed close.
 self assert:(first evaluate:'visibilityChanges')=0 description:'The original tab briefly lost visibility'.
 self assert:(pageCount value:first)=targets description:'Target count changed after cleanup'.

 "Two sources sharing a private process can release their pages in either order."
 (dir / 'saved.json') renameTo:'LoomBackgroundBrowser.json'.
 second open:'about:blank' profile:dir root:ExperimentRoot.
 self assert:(second instVarNamed:#privateBrowserPid)=pid.
 first close.
 self assert:(second evaluate:'21 * 2')=42.
 second close.
 remaining := LMPlatformTools powerShellJSON:('$browser = Get-Process -Id ',pid asString,' -ErrorAction SilentlyContinue
 ($null -eq $browser -or $browser.WaitForExit(5000)) | ConvertTo-Json') timeout:10.
 self assert:remaining description:'Private Chrome still running after last page closed'.
] ensure:[
 borrowed close. second close. first close.
 dir ensureDeleteAll].
'知乎浏览器冷启动隔离、交互浏览器后台页、滚动展开、旧版本保护及并发关闭通过'
