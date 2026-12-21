"""Interactive one-time login for the deezload Telegram scraper account.

Telegram will ask for the phone number and then the OTP it sends to that
account. Neither can be supplied by automation, which is why this script is
interactive and separate from the service.

Run from python/deezload:
    ./venv/bin/python login_session.py

After it prints LOGIN OK, start the service:
    pm2 start ecosystem.deezload.json
"""
import asyncio
import os
import sys

from dotenv import load_dotenv
from telethon import TelegramClient

# Explicit path: load_dotenv() without it looks up the caller's stack frame,
# which does not exist when this file is fed to an interpreter as stdin.
load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))


async def main() -> int:
    api_id = int(os.environ["TG_API_ID"])
    api_hash = os.environ["TG_API_HASH"]
    name = os.environ.get("TG_SESSION_NAME", "sesi_scraper")

    print(f"Session file: {name}.session")
    print("Telegram akan meminta nomor HP (format +62...) lalu kode OTP.\n")

    # start() prompts for phone and OTP when the session is not authorised.
    client = TelegramClient(name, api_id, api_hash)
    await client.start()

    me = await client.get_me()
    if me is None:
        print("LOGIN GAGAL: akun tidak terbaca.")
        return 1

    print(f"LOGIN OK: id={me.id} username={me.username} nama={me.first_name}")
    await client.disconnect()
    print("\nSekarang jalankan: pm2 start ecosystem.deezload.json")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
