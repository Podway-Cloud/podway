# Run by setup (rails runner, password in $PW, never on a command line): make admin@example.com the
# active, approved admin WITHOUT any email (this pod has no mail server), then lock the forum to
# invite-only + approval and turn off the calls home (anonymous statistics, version checks).
# Setup runs it once, at first boot (a later run would undo an owner who opened sign-ups again).
pw = ENV.fetch("PW")
u = User.find_by_email("admin@example.com")
u ||= User.create!(email: "admin@example.com", username: "admin", name: "Admin", password: pw, active: true, approved: true)
u.activate
u.grant_admin!
u.change_trust_level!(TrustLevel[4])
u.email_tokens.update_all(confirmed: true)
SiteSetting.invite_only = true
SiteSetting.must_approve_users = true
SiteSetting.share_anonymized_statistics = false
SiteSetting.version_checks = false
puts "users=#{User.real.count} admins=#{User.real.where(admin: true).count}"
