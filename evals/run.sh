# Runs the evals, and puts the results in the READMEs after a full run.
# Arguments go to `claude plugin eval`: --case rename-file runs only that case.
set -e
cd "$(dirname "${BASH_SOURCE[0]}")/.."

bun run build
# The runs have no network, so what the project depends on comes along with it.
# The install script of esbuild makes a hard link, which the runner refuses
[ -d evals/.project/node_modules ] ||
  npm ci --ignore-scripts --prefix evals/.project
# It fails when a case fails, and the READMEs have to show that too
claude plugin eval evals --scaffold --mocks off --no-publish -j 6 \
  --model claude-sonnet-5-6 \
  --allow-tools Bash Edit Write 'mcp__plugin_refactor-evals_refactor__*' \
  "$@" || true
node evals/update-readmes.mjs
