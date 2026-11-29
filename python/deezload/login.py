import os
from dotenv import load_dotenv
from telethon import TelegramClient

load_dotenv('.env')

client = TelegramClient(
    os.environ.get('TG_SESSION_NAME', 'sesi_scraper'),
    int(os.environ['TG_API_ID']),
    os.environ['TG_API_HASH'],
)

client.start()  # minta nomor, kode OTP, dan password 2FA kalau ada
me = client.loop.run_until_complete(client.get_me())
print('Login OK:', me.username or me.first_name)
client.disconnect()
