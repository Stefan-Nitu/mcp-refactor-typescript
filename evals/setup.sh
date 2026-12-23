# Fills the current directory with a fresh copy of .project/, committed to git.
set -e
evals=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

cp -R "$evals/.project/." .

# Runs have no network: tsc has to be there already, and so do vitest's types
mkdir -p node_modules/.bin node_modules/vitest
cp -R "$evals/../node_modules/typescript" node_modules/
ln -s ../typescript/bin/tsc node_modules/.bin/tsc
echo '{ "name": "vitest", "types": "index.d.ts" }' > node_modules/vitest/package.json
echo 'export declare const expect: any, test: any, vi: any;' > node_modules/vitest/index.d.ts

git init -q
git add -A
git -c user.name=eval -c user.email=eval@example.com commit -qm 'Initial commit'
