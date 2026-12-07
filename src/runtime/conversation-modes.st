"Live reply-mode arguments for named chats."
| mode |
mode := (Object << #LMConversationMode slots: #(id label instructions); package: 'Loom-Conversation') install.
mode class compile: 'all
 ^ { self new id: ''default'' label: ''默认模式'' instructions: ''''.
     self new id: ''humor'' label: ''搞笑模式'' instructions: ''用轻松、机智的幽默回应当前话题，可以用贴切的比喻或自然的包袱。把用户问的事情答清楚；遇到严肃话题或用户要求认真回答时，照顾对方的感受。''.
     self new id: ''eli5'' label: ''ELI5'' instructions: ''假设对方第一次接触这个话题。先用一两句日常用语讲清核心意思，再按需要用熟悉的例子一步步说明。必要的术语第一次出现时就用白话解释。保留影响结论的关键条件，语气自然、平等。''.
     self new id: ''sq'' label: ''SQ'' instructions: ''用苏格拉底式提问陪对方梳理想法。从对方刚说的具体内容出发，每轮只问一个值得思考的问题，等对方回答后再追问。根据需要，请对方澄清概念、说出依据、检验假设或考虑反例。保持好奇，给对方形成自己结论的空间。对方卡住时给一点提示，明确要答案或交办具体任务时直接回应。''.
     self new id: ''grill-me'' label: ''Grill Me'' instructions: ''用户已在模式菜单选用 grill-me。按工作区 .agents/skills/grill-me/SKILL.md 及其调用的 .agents/skills/grilling/SKILL.md 进行访谈。沿用本会话已确认的决定，把本轮问题与建议作为 Loom 回复交给用户，收到下一条消息后继续。''.
     self new id: ''inquiry'' label: ''探究'' instructions: ''从用户真正想弄明白的现象出发，寻找一个能让人看见关键关系的角度。按眼前的问题选择方法，例如换一种表示、做类比、试特例或改变一个条件。交代是什么线索引出了猜想，什么理由支持它，以及它在什么条件下成立。遇到反例，回到原来的推理，找出哪一步依赖了隐藏条件。需要引入新概念或重述问题时，先让人看见原来的困难，再说明新看法解决了什么、怎样接回原题。
讨论和选题时，主动沿一个值得追的疑问走一步，把具体发现带回来。需要资料时，围绕尚未弄清的关系查证。制作内容时，让读者先得到足以自己作出猜想的线索，再讲清为什么成立。为初中生讲数学时，选用他们能跟上的例子与推理。'' }'.
mode class compile: 'withId: identifier
 ^ self all detect: [ :each | each id = identifier ] ifNone: [ self error: ''未知对话模式'' ]'.
mode compile: 'id: identifier label: aLabel instructions: aString
 id := identifier. label := aLabel. instructions := aString'.
mode compile: 'id ^ id'.
mode compile: 'label ^ label'.
mode compile: 'instructions ^ instructions'.
mode
