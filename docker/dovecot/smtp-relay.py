#!/usr/bin/env python3
"""Submission server for the mail test stack (Epic #401). Not for production.

Implicit TLS on 465 with the Dovecot test certificate, AUTH PLAIN/LOGIN against
the same passwd-file as IMAP. A message for a local test user is saved into that
user's INBOX with `doveadm save`; any other recipient is dropped. This lets an
end-to-end test send from alice and see the message arrive in bob's INBOX.
"""
import base64
import socketserver
import ssl
import subprocess
import sys

USERS_FILE = "/etc/dovecot/users"
MAX_BYTES = 30 * 1024 * 1024


def load_users():
    users = {}
    with open(USERS_FILE, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line or line.startswith("#") or ":" not in line:
                continue
            name, secret = line.split(":", 1)
            users[name.lower()] = secret.removeprefix("{PLAIN}")
    return users


USERS = load_users()


def address(arg):
    start, end = arg.find("<"), arg.find(">")
    return arg[start + 1:end].strip().lower() if start != -1 and end > start else ""


class Session(socketserver.StreamRequestHandler):
    def reply(self, line):
        self.wfile.write((line + "\r\n").encode())
        self.wfile.flush()

    def readline(self):
        line = self.rfile.readline(MAX_BYTES)
        if not line:
            raise EOFError
        return line.decode("utf-8", "replace").rstrip("\r\n")

    def check(self, login, password):
        return USERS.get(login.lower()) == password

    def handle(self):
        authed, sender, rcpts = False, None, []
        self.reply("220 smtp.wgw.test ESMTP test relay")
        try:
            while True:
                line = self.readline()
                verb, _, arg = line.partition(" ")
                verb = verb.upper()
                if verb in ("EHLO", "HELO"):
                    self.wfile.write(b"250-smtp.wgw.test\r\n250-SIZE 31457280\r\n250-8BITMIME\r\n250 AUTH PLAIN LOGIN\r\n")
                    self.wfile.flush()
                elif verb == "AUTH":
                    mech, _, initial = arg.partition(" ")
                    mech = mech.upper()
                    if mech == "PLAIN":
                        if not initial:
                            self.reply("334 ")
                            initial = self.readline()
                        parts = base64.b64decode(initial).split(b"\0")
                        ok = len(parts) == 3 and self.check(parts[1].decode(), parts[2].decode())
                    elif mech == "LOGIN":
                        self.reply("334 VXNlcm5hbWU6")
                        login = base64.b64decode(self.readline()).decode()
                        self.reply("334 UGFzc3dvcmQ6")
                        ok = self.check(login, base64.b64decode(self.readline()).decode())
                    else:
                        ok = False
                    authed = authed or ok
                    self.reply("235 2.7.0 Authenticated" if ok else "535 5.7.8 Authentication failed")
                elif verb == "MAIL":
                    if not authed:
                        self.reply("530 5.7.0 Authentication required")
                        continue
                    sender, rcpts = address(arg), []
                    self.reply("250 2.1.0 Ok")
                elif verb == "RCPT":
                    if sender is None:
                        self.reply("503 5.5.1 MAIL first")
                        continue
                    rcpts.append(address(arg))
                    self.reply("250 2.1.5 Ok")
                elif verb == "DATA":
                    if not rcpts:
                        self.reply("503 5.5.1 RCPT first")
                        continue
                    self.reply("354 End data with <CR><LF>.<CR><LF>")
                    chunks = []
                    while True:
                        raw = self.rfile.readline(MAX_BYTES)
                        if not raw or raw in (b".\r\n", b".\n"):
                            break
                        chunks.append(raw[1:] if raw.startswith(b"..") else raw)
                    message = b"".join(chunks)
                    for rcpt in rcpts:
                        if rcpt in USERS:
                            subprocess.run(["doveadm", "save", "-u", rcpt, "-m", "INBOX"], input=message, check=False)
                    print(f"smtp-relay: delivered {len(message)} bytes to {sum(r in USERS for r in rcpts)} local recipient(s)", flush=True)
                    sender, rcpts = None, []
                    self.reply("250 2.0.0 Ok: queued")
                elif verb == "RSET":
                    sender, rcpts = None, []
                    self.reply("250 2.0.0 Ok")
                elif verb == "NOOP":
                    self.reply("250 2.0.0 Ok")
                elif verb == "QUIT":
                    self.reply("221 2.0.0 Bye")
                    return
                else:
                    self.reply("502 5.5.2 Command not recognized")
        except (EOFError, ConnectionError, ssl.SSLError):
            return


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, port):
        super().__init__(("0.0.0.0", port), Session)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain("/etc/dovecot/tls/cert.pem", "/etc/dovecot/tls/key.pem")
        self.socket = context.wrap_socket(self.socket, server_side=True, do_handshake_on_connect=True)

    def handle_error(self, request, client_address):
        print("smtp-relay: session error", file=sys.stderr, flush=True)


if __name__ == "__main__":
    Server(465).serve_forever()
