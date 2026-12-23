# Evals

Do the tool descriptions work? Each case gives Claude one request in a small project and
checks what it leaves behind: the files, which tools ran, and whether a call failed.
There is no AI judge.

Only the tool descriptions and the server instructions are tested. The bundled skill is
not, because the runner uses `claude -p`, which does not load skills from MCP servers.

## Run

```bash
bun run build
claude plugin eval evals --scaffold --mocks off --no-publish -j 4 \
  --model claude-sonnet-5-6 \
  --allow-tools Bash Edit Write 'mcp__plugin_refactor-evals_refactor__*'
```

Every run calls the model and counts against your Claude plan or API bill. `--case
rename-file` runs one case, `--ablation none` skips the runs without the server, and
`--max-cost-usd` sets a ceiling.

## Read the results

The report is in `cases/results/<timestamp>/report.html`.

- `WITH` is the score with the server, `W/OUT` the score when Claude has to edit by hand.
- `used-server` and `used-infer-return-type` cannot pass without the server. When the runs
  without it are included, they are reported but not scored; with `--ablation none` they
  are scored. `return-types` only counts as passed if the second one passes.

## Layout

- `.project/`: the shop app every case starts from. The dot keeps `bun test` from running
  its tests.
- `setup.sh`: copies the app into the empty folder of a run. The runner only accepts a
  script inside the case folder, so each case has a `setup.sh` that calls this one.
- `cases/<name>/case.yaml`: the prompt and its graders.
