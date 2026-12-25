---
"@kigu/dev": patch
---

`kigu-check-code --input` reports parsed input that is used without a check, as `unchecked-input`. The value decoded by
`JSON.parse`, by `json()` and by the listed functions of the stack must go into `unknown` until a guard, `readJSON()` or
`checkInput()` has checked it. A stream or token keeps its own type, with unknown lines or an unknown payload. The README
lists the functions. An exception is written as `// kigu-allow unchecked-input: <reason>`, which `kigu-check-comments`
accepts too. Both commands now agree on what a reason is: it needs a letter or a digit.
