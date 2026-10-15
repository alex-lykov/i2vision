you're currently working on vscode extension (subproject in vscode-app folder). 
during each task you can analyze the prompts(messages), state machine, flow and tool calls functionalities of the vscode extension project itself in order to improve step by step the overall behavior.

## Build / Verify (canonical)

Run TypeScript checks with the LOCAL compiler (registry `tsc` / `npx tsc` are hijacked stubs):

```
cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./
```

Full build: `cd vscode-app && npm run compile` (runs `tsc -p ./` + resource copy).
