# Fills the current directory with a fresh copy of .project/, committed to git.
set -e
project="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/.project"

# -c shares the blocks of node_modules with the copy, which only macOS can
cp -cR "$project/." . 2> /dev/null || cp -R "$project/." .

git init -q
git add -A
git -c user.name=eval -c user.email=eval@example.com commit -qm 'Initial commit'
