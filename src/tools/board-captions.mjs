// Compare only; preserve the author's punctuation, equations and spacing for speech.
const compact = text => text.normalize('NFKC').replace(/\s+/gu, '');
const shapeAction = /^(?:绘制|画|添加|加上|放置|放上|标出)(?:出|上|了)?(?:[一二三四五六七八九十两\d]*[个条根只])?(?:.{1,12}的)?/u;
const shapeName = /^(?:矩形框?|方框|框|圆角矩形|圆圈?|椭圆|菱形|长方形|正方形|三角形|节点|箭头|连线|直线|线段|线)(?:叫作|标为|写上|:)?(?:□|[A-Za-z\d]+)?$/u;
const drawingActions = [
  /^(?:从|由).+箭头(?:指向|连到|连接到|到).+$/u,
  /^(?:从|由).+(?:到|向|至).+(?:画|加)(?:出|上)?(?:一[条个根])?(?:箭头|连线|直线)$/u,
  /^(?:用|画出?|绘制)?(?:一[个条根])?(?:箭头|连线)(?:从.+)?(?:指向|连接|连到).+$/u,
  /^(?:从|由).{1,80}(?:画线|连线|连|指向)(?:到|至)?(?:□|[A-Za-z\d]+)$/u,
  /^(?:用箭头|用线)?(?:连接|连起|连上|放置|画出)□(?:和|与|到|至|跟)□$/u,
  /^□(?:→□)*$/u,
  /^(?:在框[内里]|框里|上面)?(?:写上|写下|写着|标注|填写|放置|画出)□$/u,
  /^(?:依次)?画出第[一二三四五六七八九十\d]+(?:至第[一二三四五六七八九十\d]+)?笔$/u,
  /^(?:绘制空间笔迹|搭建庭院|回到全图|画框|连线)$/u,
];

function drawingOnly(clause) {
  const text = clause.replace(/^(?:我们|现在|接下来|首先|然后|最后|先|再|依次|这里|请)+/u, '')
    .replace(/^在.{0,8}?(?:边|侧|方|面|中间)/u, '');
  // A gesture can orient the audience while explaining a relationship.
  if (/表示|代表|说明|意味着|因为|所以|为了|从而|可见|用于|用来|对应|得到|表明|体现|反映|原因|关系|为什么|如何|可以|需要|才能|以便/u.test(text)) return false;
  const shape = text.replace(shapeAction, '');
  return (shape !== text && shapeName.test(shape)) || drawingActions.some(pattern => pattern.test(text));
}

export function validateBoardCaptions(document, steps, purpose, check) {
  if (purpose === 'drawing-tutorial') return;
  // A diagram label can itself contain commas, question marks or verbs.
  // Leave free text alone: reading a poem or a formula can be the lesson.
  const labels = [...new Set(document.marks.filter(mark => mark.type === 'shape' && mark.label)
    .map(mark => compact(mark.label)).filter(Boolean))].sort((a,b) => b.length - a.length);
  for (const [index, step] of steps.entries()) {
    let text = compact(step.caption);
    for (const label of labels) text = text.replaceAll(label, '□');
    const clauses = text.replace(/[“「『"]([^”」』"]+)[”」』"]/gu,
      (quoted, inner, pos) => (pos > 0 || inner === '□') ? '□' : quoted)
      .split(/[,，、;。.!?]+/u).filter(Boolean);
    check(clauses.some(clause => !drawingOnly(clause)),
      '第 ' + (index + 1) + ' 步只描述了绘图动作或照读框中文字。请讲清这一步的含义、原因或结论。');
  }
}
