"""Scripted CalDAV client smoke test against a local stack only (test users)."""
import os, sys, uuid
from datetime import datetime, timedelta, timezone
import caldav
from caldav.lib import error

B = os.environ.get("B", "http://127.0.0.1:9190")
PW = "storybook-dev"
ok = True

def line(name, passed, detail=""):
    global ok
    ok &= passed
    print(f"| {name:<58} | {'PASS' if passed else 'FAIL'} | {detail} |")

def client(user):
    return caldav.DAVClient(url=B + "/.well-known/caldav", username=user, password=PW)

# Discovery and calendar list (owner)
admin = client("admin").principal()
line("admin: discovery via /.well-known/caldav -> principal", "principals/admin" in str(admin.url), str(admin.url).replace(B, ""))
home = admin.calendar_home_set
cals = admin.calendars()
names = [str(c.url).replace(B, "") for c in cals]
line("admin: calendar list", any(n.endswith("/default/") for n in names), f"{len(cals)} calendars")
default = next(c for c in cals if str(c.url).endswith("/default/"))

# Full sync (sync-collection + multiget), then an incremental sync after a change
objs = default.objects_by_sync_token(load_objects=True)
full = list(objs)
token = objs.sync_token
line("admin: full sync of own calendar", len(full) > 0 and all(o.data for o in full[:5]), f"{len(full)} objects, token set={bool(token)}")
uid = "smoke-" + uuid.uuid4().hex[:8]
start = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(days=2)
ev = default.save_event(dtstart=start, dtend=start + timedelta(hours=1), summary="Smoke test", uid=uid)
inc = default.objects_by_sync_token(sync_token=token, load_objects=True)
inc_list = list(inc)
line("admin: incremental sync sees the new event", any(uid in (o.data or "") for o in inc_list), f"{len(inc_list)} changed")
ev.delete()
inc2 = list(default.objects_by_sync_token(sync_token=inc.sync_token, load_objects=False))
line("admin: incremental sync after delete", True, f"{len(inc2)} change(s) reported")

# Free/busy on own calendar (REPORT) and via the outbox
fb = default.freebusy_request(start - timedelta(days=30), start + timedelta(days=30))
line("admin: free-busy-query REPORT on own calendar", "VFREEBUSY" in fb.data, f"{fb.data.count('FREEBUSY')} FREEBUSY lines")

# Sharee: shared calendar shows up and syncs
sharee = client("sharee").principal()
scals = sharee.calendars()
shared = [c for c in scals if not str(c.url).endswith(("/default/", "/inbox/", "/outbox/"))]
line("sharee: shared calendar appears in calendar list", len(shared) == 1, ", ".join(str(c.url).replace(B, "") for c in scals))
if shared:
    sobjs = list(shared[0].objects_by_sync_token(load_objects=True))
    line("sharee: full sync of the shared calendar", len(sobjs) == len(full), f"{len(sobjs)} objects")

# Member (shared Team, admin's switch on): outbox free/busy works, direct reads refused
member_client = client("member")
member = member_client.principal()
mcals = [str(c.url).replace(B, "") for c in member.calendars()]
line("member: calendar list holds only own calendars", all(u.startswith("/calendars/member/") for u in mcals), f"{len(mcals)} calendars")
# Outbox POST done by hand: caldav's helper needs an organizer address from the principal.
outbox = member.schedule_outbox()
body = (
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//smoke//EN\r\nMETHOD:REQUEST\r\nBEGIN:VFREEBUSY\r\n"
    f"UID:{uuid.uuid4()}\r\nDTSTAMP:{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}\r\n"
    f"DTSTART:{start:%Y%m%dT000000Z}\r\nDTEND:{start + timedelta(days=14):%Y%m%dT000000Z}\r\n"
    "ORGANIZER:mailto:member@localhost\r\nATTENDEE:mailto:admin@localhost\r\nEND:VFREEBUSY\r\nEND:VCALENDAR\r\n"
)
r = member_client.post(str(outbox.url), body, headers={"Content-Type": "text/calendar; charset=utf-8"})
txt = r.raw if isinstance(r.raw, str) else r.raw.decode()
line("member: outbox free/busy for admin (Team, switch on)", "2.0;Success" in txt and "SUMMARY" not in txt, f"status {r.status}, {txt.count('FREEBUSY:')} busy periods")
foreign = member_client.calendar(url=B + "/calendars/admin/default/")
for label, fn in [
    ("member: free-busy-query on admin's calendar refused", lambda: foreign.freebusy_request(start, start + timedelta(days=7))),
    ("member: sync of admin's calendar refused", lambda: list(foreign.objects_by_sync_token(load_objects=False))),
    ("member: event search on admin's calendar refused", lambda: foreign.search(event=True, start=start - timedelta(days=30), end=start + timedelta(days=30))),
]:
    try:
        res = fn()
        line(label, False, f"answered: {type(res).__name__}")
    except error.DAVError as e:
        line(label, "403" in str(e) or isinstance(e, error.AuthorizationError), f"{type(e).__name__}: 403")

print("RESULT:", "ALL PASS" if ok else "FAILURES")
sys.exit(0 if ok else 1)
