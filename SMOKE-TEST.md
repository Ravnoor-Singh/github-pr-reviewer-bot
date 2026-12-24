# ReviewBot smoke test

This file exists only to trigger an automated review. Do not merge.

```js
function isEmpty(value) {
  // BUG: loose equality, and empty string check is wrong for 0/false
  if (value == null || value == "") return true;
  return false;
}

const password = "hunter2"; // hardcoded secret example
console.log(isEmpty(password));
```
