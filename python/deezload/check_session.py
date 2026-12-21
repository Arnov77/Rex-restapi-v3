"""One-shot check: is the Telegram session for the deezload scraper still valid?

Reads the same .env the service uses, connects with the session file, and
reports whether Telegram still authorises it. Creates the session file if it
was missing, which is why it must run before the service is restarted.
"""
import asyncio
import os
import sys

from dotenv import load_dotenv
from telethon import TelegramClient

load_dotenv()

api_id = int(os.environ["TG_API_ID"])
api_hash = os.environ["TG_API_HASH"]
name = os.environ.get("TG_SESSION_NAME", "sesi_scraper")


async def main() -> int:
    client = TelegramClient(name, api_id, api_hash)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            print("STATUS=NOT_AUTHORIZED")
            return 2
        me = await client.get_me()
        print(f"STATUS=OK id={me.id} username={me.username} name={me.first_name}")
        return 0
    finally:
        await client.disconnect()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
