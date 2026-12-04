import json, pathlib
md = pathlib.Path("public/prompts/system-prompt.md").read_text()
out = "// GENERATED from public/prompts/system-prompt.md - regenerate: python3 scripts/gen_prompt.py\nexport default " + json.dumps(md, ensure_ascii=False) + ";\n"
pathlib.Path("src/prompt.gen.ts").write_text(out)
print("prompt.gen.ts regenerated")
