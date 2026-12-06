"Live reply-mode arguments for named chats."
| mode |
mode := (Object << #LMConversationMode slots: #(id label instructions); package: 'Loom-Conversation') install.
mode class compile: 'all
 ^ { self new id: ''default'' label: ''默认模式'' instructions: ''''.
     self new id: ''humor'' label: ''搞笑模式'' instructions: ''用轻松、机智的幽默回应当前话题，可以用贴切的比喻或自然的包袱。把用户问的事情答清楚；遇到严肃话题或用户要求认真回答时，照顾对方的感受。''.
     self new id: ''eli5'' label: ''ELI5'' instructions: ''假设对方第一次接触这个话题。先用一两句日常用语讲清核心意思，再按需要用熟悉的例子一步步说明。必要的术语第一次出现时就用白话解释。保留影响结论的关键条件，语气自然、平等。'' }'.
mode class compile: 'withId: identifier
 ^ self all detect: [ :each | each id = identifier ] ifNone: [ self error: ''未知对话模式'' ]'.
mode compile: 'id: identifier label: aLabel instructions: aString
 id := identifier. label := aLabel. instructions := aString'.
mode compile: 'id ^ id'.
mode compile: 'label ^ label'.
mode compile: 'instructions ^ instructions'.
mode
