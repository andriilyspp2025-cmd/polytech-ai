import json, pathlib
md = pathlib.Path("public/prompts/system-prompt.md").read_text()
pathlib.Path("src/prompt.gen.ts").write_text("// GENERATED from public/prompts/system-prompt.md — regenerate with: python3 scripts/gen_prompt.py\\nexport default " + json.dumps(md, ensure_ascii=False) + ";\\n")
print("prompt.gen.ts regenerated")
