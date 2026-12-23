"""Command line helper for the support team."""

import json
import sys


def load_user(user_id):
    with open("users.json") as source:
        return json.load(source)[user_id]


def greeting(user_id):
    user = load_user(user_id)
    return f"Hello {user['name']}"


if __name__ == "__main__":
    print(greeting(sys.argv[1]))
