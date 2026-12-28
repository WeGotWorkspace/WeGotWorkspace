# Two-factor sign-in

Two-factor sign-in asks for a second thing when you sign in: a 6-digit code from an authenticator app on your phone. Someone who learns your password still cannot sign in without your phone.

It is off until you turn it on, for each person separately. Nothing changes for anyone who leaves it off, unless an admin requires it for everyone or for admins (see [Required by your workspace](#required-by-your-workspace)).

You need an authenticator app, for example the one built into your phone's password manager, Google Authenticator, Microsoft Authenticator, 2FAS or Aegis. Any app that supports "TOTP" codes works.

## Turn it on

1. Open **Settings → Security**.
2. Under **Two-factor sign-in**, click **Turn on** and enter your account password.
3. Scan the QR code with your authenticator app. Can't scan? Type the **setup key** into the app instead.
4. Enter the 6-digit code the app shows, and click **Turn on**.
5. Save your **recovery codes** (see below), tick **I saved these codes somewhere safe**, and click **Done**.

Turning it on signs you out everywhere, also in the browser you are using. Sign in again with your password and a code from the app.

**Before you start:** if a calendar or contacts app on your phone or computer uses your account password, it stops syncing once two-factor is on. The setup tells you when such an app last signed in. Make an app password for it first (see [App passwords](#app-passwords-for-calendar-and-contacts-apps)).

If the app's codes are refused, check that the time on your phone is set automatically. The codes depend on the clock.

## Signing in

After your username and password, the sign-in page asks for the code from your authenticator app. Each code works once and changes every 30 seconds.

Signing in to WeGotWorkspace once keeps you signed in on that device as before. You are not asked for a code again until you sign out or your session ends.

Connecting an AI assistant uses the same two steps: your password, then a code (see [Connect an AI assistant](mcp-connect.md)).

## Required by your workspace

An admin can require two-factor sign-in. If you don't have it yet, the sign-in page asks you to set it up right after your password:

1. Scan the QR code with your authenticator app, or type the setup key.
2. Enter the 6-digit code it shows and click **Turn on**.
3. Save your recovery codes, tick **I saved these codes somewhere safe**, and click **Continue**.

Until the date the page shows, you can click **Skip for now** and sign in with your password alone. After that date, you need to set it up to sign in.

Your workspace can also accept only app passwords from calendar, contacts and files apps. If such an app still uses your account password, you get a notification with the date it stops working. Make an app password for it before then (see below).

## App passwords for calendar and contacts apps

Calendar, contacts and files apps (Apple Calendar, Thunderbird, DAVx⁵ and similar) cannot ask for a code. With two-factor on, they need an **app password** instead of your account password. You can also use app passwords with two-factor off, for example to give each app its own password.

To make one:

1. Open **Settings → Security**, and under **App passwords** click **Create app password**.
2. Give it a name you will recognise, like "Calendar on my laptop".
3. With two-factor on, enter a code from your authenticator app. With two-factor off, enter your account password.
4. Click **Save**. Copy the app password now: it is shown only once.
5. In the calendar or contacts app, use your normal username and this app password. The spaces in it do not matter.

Make one app password per app or device. The list shows when each was last used and by which app.

- **Revoke** stops one app password right away. That app stops syncing until you give it a new one.
- **Revoke all** stops every app password at once, for example after losing a laptop.

An app password only works for calendar, contacts, files and Meet apps. It never signs in to the web app or connects an assistant.

## Recovery codes

When you turn on two-factor, you get ten recovery codes. Each one signs you in once without your phone. Keep them somewhere safe and separate from your phone, for example in a password manager or printed.

**Settings → Security** shows how many are left. When you are running low, click **Replace** next to **Recovery codes** and enter a code from your app. You get ten new codes, and the old ones stop working.

## Lost or new phone

1. On the sign-in page, enter your password, then click **Use a recovery code** and enter one of your saved codes.
2. Scan the new QR code with the authenticator app on your new phone, and enter the code it shows.
3. Save the ten new recovery codes you get, and click **Continue**.

This signs you out on every other device. Your old phone's codes stop working.

Lost your phone and your recovery codes? Ask an admin to reset two-factor for you (see below). After that, you sign in with your password alone and can turn it on again.

## Turn it off

Open **Settings → Security**, click **Turn off** and enter a code from your authenticator app. Signing in then asks for your password only. Your app passwords keep working, and calendar and contacts apps may use your account password again.

## Too many wrong codes

After 10 wrong codes within an hour, code entry is locked for an hour, also for the right code. The sign-in page says when you can try again.

Calendar and contacts apps that keep sending a wrong or old password are slowed down the same way as before. That never blocks a correct app password, so your other apps keep syncing.

## For admins

### Require two-factor and app passwords

Open **Admin → Security**. The settings apply to everyone in this workspace.

**Require two-factor sign-in**

- **Nobody** (default): each person decides.
- **Admins**: every admin must have two-factor sign-in.
- **Everyone**: every user must have it.

To pick **Admins** or **Everyone**, turn on two-factor for your own account first. That way, a rule you save can never lock you out.

People the rule covers who don't have it yet are asked to set it up the next time they sign in. Until the grace period ends, they can skip it. People who are already signed in stay signed in during the grace period; after it, they are signed out at their next session refresh and asked to set it up when they sign in again. The page lists who still needs to set it up, and how often each person skipped.

After the grace period, two-factor also covers calendar, contacts and files apps: a covered person without it needs an app password there. When you make the rule stricter, the people it covers who used their account password in such an app in the last 30 days get a notification to make an app password.

Guests and people from other servers are never covered: they don't sign in with a password here. An admin reset still works while a rule is on; that person is asked to set up two-factor again at their next sign-in.

**How apps sign in** (calendar, contacts and files apps, like Apple Calendar, Thunderbird, DAVx⁵, Finder or Windows Explorer)

- **Account password or app password** (default).
- **App passwords only**: the account password stops working for these apps when the grace period ends. Everyone who used their account password in such an app in the last 30 days gets a notification to make an app password.
- **Off**: these apps cannot sign in at all, not even with an app password, starting right away.

The web app, the WeGotDrive app and AI assistants are not affected by this setting. Once the two-factor grace period has ended, a person the two-factor rule covers can only use app passwords in these apps too, whatever this setting says.

**Grace period**: how long before a stricter rule is enforced: Immediately, 1, 3, 7 (the default), 14 or 30 days. The `wgw:security-policy` command accepts any number from 0 to 90. The grace period starts when you make a rule stricter, and does not restart when you loosen it again. Going from Admins to Everyone gives the people it newly covers a new grace period; admins keep the deadline they already had.

Before a stricter rule is saved, you see who it affects. Every change is listed under **Recent changes** with who made it and when.

The same settings from the server:

```bash
cd packages/api
php artisan wgw:security-policy --two-factor=everyone --grace-days=14
php artisan wgw:security-policy --protocol=app_passwords_only
php artisan wgw:security-policy            # shows the current settings
```

Values: `--two-factor=off|admins|everyone`, `--protocol=account_password_allowed|app_passwords_only|off`, `--grace-days=0..90`. Changes from the command line are listed with `cli` as who made them. This is also the way back if you lose access to every admin account.

### Reset someone's two-factor

Open **Admin → Users** and click the shield icon (**Reset two-factor sign-in**) next to the person, then confirm. The icon only shows for people who have two-factor on, and not for yourself: you turn your own off in Settings.

A reset removes their authenticator and recovery codes and signs them out everywhere. They sign in with their password alone and can set up two-factor again. Their app passwords keep working.

### Reset from the command line

If you are the only admin and lost your phone and recovery codes, reset yourself on the server:

```bash
cd packages/api
php artisan wgw:mfa:reset USERNAME
```

With the Docker install:

```bash
docker compose exec -u www-data web php /var/www/html/packages/api/artisan wgw:mfa:reset USERNAME
```

The reset also helps when the server's `APP_KEY` changed and stored authenticators can no longer be read: those people cannot sign in until they are reset.

### What does not turn it off

A password reset by email, or an admin setting a new password, does not turn two-factor off. Only the person (with a code), an admin reset, or the command above does.

For the API, see [`packages/api/docs/api-auth.md`](../packages/api/docs/api-auth.md#two-factor-sign-in).
