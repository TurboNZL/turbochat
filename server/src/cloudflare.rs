//! Cloudflare provisioning for `turbochat-server setup`, following docs/CLOUDFLARE.md of the engine:
//! tunnel + DNS, an Access service token with a Service Auth policy on the origin hostname, a Pages project
//! (variables, custom domain) and a first deploy. Talks to the API through `curl` so no TLS stack is compiled in.
//! The API token is used for this run only and is never written to disk.
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

pub struct Provisioned {
    pub tunnel_token: String,
    pub access_id: String,
    pub access_secret: String,
}

pub struct Cf { token: String, base: String }

pub fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// "a.b.example.org" -> ["a.b.example.org", "b.example.org", "example.org"] (the zone is one of these)
pub fn suffixes(host: &str) -> Vec<String> {
    let l: Vec<&str> = host.split('.').collect();
    (0..l.len().saturating_sub(1)).map(|i| l[i..].join(".")).collect()
}

fn curl_quote(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

impl Cf {
    pub fn new(token: &str) -> Cf {
        Cf { token: token.into(), base: std::env::var("TURBOCHAT_CF_API").unwrap_or_else(|_| "https://api.cloudflare.com/client/v4".into()) }
    }

    /// One API call. The token and the body go to curl on stdin (`-K -`), never on the command line, so `ps` shows neither.
    pub fn call(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
        let mut cfg = format!("url = \"{}{}\"\nrequest = \"{}\"\nsilent\nshow-error\nheader = \"Authorization: Bearer {}\"\nheader = \"Content-Type: application/json\"\n",
            curl_quote(&self.base), curl_quote(path), method, curl_quote(&self.token));
        if let Some(b) = body { cfg.push_str(&format!("data-binary = \"{}\"\n", curl_quote(&b.to_string()))); }
        let mut child = Command::new("curl").args(["-K", "-"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn().map_err(|e| format!("cannot run curl: {e}"))?;
        child.stdin.take().unwrap().write_all(cfg.as_bytes()).map_err(|e| e.to_string())?;
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_slice(&out.stdout)
            .map_err(|_| format!("{method} {path}: no JSON answer ({})", String::from_utf8_lossy(&out.stderr).trim()))?;
        if v["success"].as_bool() == Some(true) { return Ok(v["result"].clone()); }
        let msgs: Vec<String> = v["errors"].as_array().map(|a| a.iter().map(|e| e["message"].as_str().unwrap_or("?").to_string()).collect()).unwrap_or_default();
        Err(format!("{method} {path}: {}", msgs.join("; ")))
    }
    fn get(&self, p: &str) -> Result<Value, String> { self.call("GET", p, None) }
}

fn first<'a>(v: &'a Value) -> Option<&'a Value> { v.as_array().and_then(|a| a.first()) }
fn s(v: &Value) -> String { v.as_str().unwrap_or("").to_string() }
fn step(msg: &str) { println!("  - {msg}"); }

/// Creates or updates everything; safe to run again (resources are found by name; the service token secret is rotated).
pub fn provision(cf: &Cf, app_host: &str, origin_host: &str, port: u16, origin_secret: &str, web_dir: &std::path::Path) -> Result<Provisioned, String> {
    // Account-owned tokens and user tokens verify at different endpoints, so a failed verify is not fatal: the zone lookup and the
    // permission check below say what is actually wrong.
    if let Ok(who) = cf.get("/user/tokens/verify") { step(&format!("API token is {}", s(&who["status"]))); }

    // zone and account, from the hostname
    let mut zone = None; let mut last_err = None;
    for cand in suffixes(origin_host) {
        match cf.get(&format!("/zones?name={cand}")) {
            Ok(z) => { if let Some(z) = first(&z) { zone = Some(z.clone()); break; } }
            Err(e) => last_err = Some(e),
        }
    }
    let zone = zone.ok_or_else(|| match last_err {
        Some(e) => format!("Cloudflare refused the zone lookup ({e}). The token needs Zone > Zone > Read, and its Zone Resources must include your domain."),
        None => format!("no zone for {origin_host} on this Cloudflare account. The domain has to be added to Cloudflare (Websites) first, and the token's Zone Resources must include it."),
    })?;
    let (zid, acc) = (s(&zone["id"]), s(&zone["account"]["id"]));
    step(&format!("zone {} (account {})", s(&zone["name"]), &acc[..acc.len().min(6)]));
    preflight(cf, &acc, &zid)?;

    // 1. tunnel + ingress + DNS (docs/CLOUDFLARE.md 2.1)
    let tname = format!("turbochat-{origin_host}");
    let found = cf.get(&format!("/accounts/{acc}/cfd_tunnel?name={tname}&is_deleted=false"))?;
    let tid = match first(&found) {
        Some(t) => { step("tunnel exists, reusing it"); s(&t["id"]) }
        None => {
            let sec = crate::config::random_secret().map_err(|e| e.to_string())?;
            let raw: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&sec[i * 2..i * 2 + 2], 16).unwrap()).collect();
            let t = cf.call("POST", &format!("/accounts/{acc}/cfd_tunnel"), Some(json!({"name": tname, "config_src": "cloudflare", "tunnel_secret": b64(&raw)})))?;
            step("tunnel created"); s(&t["id"])
        }
    };
    cf.call("PUT", &format!("/accounts/{acc}/cfd_tunnel/{tid}/configurations"), Some(json!({"config": {"ingress": [
        {"hostname": origin_host, "service": format!("http://localhost:{port}")}, {"service": "http_status:404"}]}})))?;
    step(&format!("tunnel routes {origin_host} to localhost:{port}"));
    let tunnel_token = s(&cf.get(&format!("/accounts/{acc}/cfd_tunnel/{tid}/token"))?);
    upsert_cname(cf, &zid, origin_host, &format!("{tid}.cfargotunnel.com"))?;
    step("DNS for the tunnel hostname");

    // 2. Access: service token, Service Auth policy, application (docs/CLOUDFLARE.md 2.2, 2.3)
    let sname = format!("turbochat-{origin_host}");
    let toks = cf.get(&format!("/accounts/{acc}/access/service_tokens?name={sname}"))?;
    let tok = match first(&toks) {
        Some(t) => { step("service token exists, rotating its secret"); cf.call("POST", &format!("/accounts/{acc}/access/service_tokens/{}/rotate", s(&t["id"])), None)? }
        None => { step("service token created (valid one year)"); cf.call("POST", &format!("/accounts/{acc}/access/service_tokens"), Some(json!({"name": sname, "duration": "8760h"})))? }
    };
    let (tok_id, access_id, access_secret) = (s(&tok["id"]), s(&tok["client_id"]), s(&tok["client_secret"]));
    if access_secret.is_empty() { return Err("Cloudflare did not return the service token secret".into()); }
    let pname = format!("turbochat-apps-{origin_host}");
    let rule = json!({"name": pname, "decision": "non_identity", "include": [{"service_token": {"token_id": tok_id}}]});
    let pols = cf.get(&format!("/accounts/{acc}/access/policies"))?;
    let pol_id = match pols.as_array().and_then(|a| a.iter().find(|p| p["name"] == pname)) {
        Some(p) => { let id = s(&p["id"]); cf.call("PUT", &format!("/accounts/{acc}/access/policies/{id}"), Some(rule))?; id }
        None => s(&cf.call("POST", &format!("/accounts/{acc}/access/policies"), Some(rule))?["id"]),
    };
    let app_body = json!({"name": format!("turbochat {origin_host}"), "domain": origin_host, "type": "self_hosted", "session_duration": "24h", "app_launcher_visible": false, "policies": [pol_id]});
    let apps = cf.get(&format!("/accounts/{acc}/access/apps"))?;
    match apps.as_array().and_then(|a| a.iter().find(|x| x["domain"] == origin_host)) {
        Some(a) => { cf.call("PUT", &format!("/accounts/{acc}/access/apps/{}", s(&a["id"])), Some(app_body))?; }
        None => { cf.call("POST", &format!("/accounts/{acc}/access/apps"), Some(app_body))?; }
    }
    step("Access protects the tunnel hostname (Service Auth only)");

    // 3. Pages project, variables, custom domain (docs: Pages API)
    // pages.dev names are global, so a bare "chat" would collide: prefix it
    let project = format!("turbochat-{}", app_host.split('.').next().unwrap_or("app"));
    if cf.get(&format!("/accounts/{acc}/pages/projects/{project}")).is_err() {
        cf.call("POST", &format!("/accounts/{acc}/pages/projects"), Some(json!({"name": project, "production_branch": "main"})))?;
        step(&format!("Pages project {project} created"));
    } else { step(&format!("Pages project {project} exists")); }
    connect_git(cf, &acc, &project);
    let origin_url = format!("https://{origin_host}");
    cf.call("PATCH", &format!("/accounts/{acc}/pages/projects/{project}"), Some(json!({"deployment_configs": {"production": {"env_vars": {
        "ORIGIN_URL": {"type": "plain_text", "value": origin_url},
        "ORIGIN_SECRET": {"type": "secret_text", "value": origin_secret},
        "ORIGIN_ACCESS_ID": {"type": "plain_text", "value": access_id},
        "ORIGIN_ACCESS_SECRET": {"type": "secret_text", "value": access_secret}}}}})))?;
    step("Pages variables set (secrets stored encrypted)");
    match cf.call("POST", &format!("/accounts/{acc}/pages/projects/{project}/domains"), Some(json!({"name": app_host}))) {
        Ok(_) => step(&format!("custom domain {app_host} attached")),
        Err(e) if e.contains("already") => step("custom domain already attached"),
        Err(e) => return Err(e),
    }
    if suffixes(app_host).iter().any(|z| *z == s(&zone["name"])) {
        upsert_cname(cf, &zid, app_host, &format!("{project}.pages.dev"))?;
        step("DNS for the app hostname");
    } else { println!("  ! {app_host} is not in zone {}; add a CNAME to {project}.pages.dev yourself", s(&zone["name"])); }

    // 4. first deploy with wrangler (needs Node; installed with apt when missing)
    deploy(&cf.token, &acc, &project, web_dir)?;
    Ok(Provisioned { tunnel_token, access_id, access_secret })
}

/// The repository the site is built from (a fork can set TURBOCHAT_REPO=owner/name).
pub fn repo() -> String { std::env::var("TURBOCHAT_REPO").unwrap_or_else(|_| "TurboNZL/turbochat".into()) }

/// Stamps the commit id into the client so the sign-in screen can show which copy of the site is loaded.
const BUILD_COMMAND: &str = "sed -i \"s/__BUILD__/$(printf '%.7s' \"$CF_PAGES_COMMIT_SHA\")/\" public/js/version.js";

/// Request body that makes Pages build the site from the repository: root `web`, no build step, output `public`.
pub fn git_source_body(repo: &str) -> Value {
    let (owner, name) = repo.split_once('/').unwrap_or(("", repo));
    json!({
        "source": {"type": "github", "config": {"owner": owner, "repo_name": name, "production_branch": "main",
            "production_deployments_enabled": true, "preview_deployment_setting": "none", "pr_comments_enabled": false}},
        "build_config": {"root_dir": "web", "build_command": BUILD_COMMAND, "destination_dir": "public"}})
}

/// Connects the Pages project to the GitHub repository so every push to main updates the site. Not fatal: Cloudflare only accepts
/// it once its GitHub app has been authorised for the repository (a one-time step in the dashboard), so on refusal the site stays a
/// direct upload and the steps are printed.
fn connect_git(cf: &Cf, acc: &str, project: &str) {
    let path = format!("/accounts/{acc}/pages/projects/{project}");
    if let Ok(p) = cf.get(&path) {
        if !s(&p["source"]["type"]).is_empty() {
            // keep the build settings current (the build command was added later), without touching the repository link
            match cf.call("PATCH", &path, Some(json!({"build_config": git_source_body(&repo())["build_config"]}))) {
                Ok(_) => step("Pages project already builds from a git repository; build settings updated"),
                Err(e) => println!("  ! Pages project builds from git, but its build settings were not updated: {e}"),
            }
            return;
        }
    }
    let repo = repo();
    match cf.call("PATCH", &path, Some(git_source_body(&repo))) {
        Ok(_) => step(&format!("Pages project builds from github.com/{repo} (every push to main updates the site)")),
        Err(e) => {
            println!("  ! could not connect the Pages project to github.com/{repo}: {e}");
            println!("    The site is uploaded directly instead. To have pushes update it, authorise Cloudflare's GitHub app once:");
            println!("    Workers & Pages > {project} > Settings > Build > Git repository > Connect, pick {repo}, branch main,");
            println!("    root directory web, build output directory public, empty build command. Then run setup again.");
        }
    }
}

/// Reads one thing per permission the setup needs, so a token that lacks one is named instead of failing half way.
fn preflight(cf: &Cf, acc: &str, zid: &str) -> Result<(), String> {
    let checks = [
        (format!("/accounts/{acc}/cfd_tunnel?per_page=1&is_deleted=false"), "Account > Cloudflare Tunnel"),
        (format!("/accounts/{acc}/access/apps?per_page=1"), "Account > Access: Apps and Policies"),
        (format!("/accounts/{acc}/access/policies?per_page=1"), "Account > Access: Apps and Policies"),
        (format!("/accounts/{acc}/access/service_tokens?per_page=1"), "Account > Access: Service Tokens"),
        (format!("/accounts/{acc}/pages/projects?per_page=1"), "Account > Cloudflare Pages"),
        (format!("/zones/{zid}/dns_records?per_page=1"), "Zone > DNS"),
    ];
    let mut missing: Vec<&str> = vec![];
    for (path, need) in &checks {
        if cf.get(path).is_err() && !missing.contains(need) { missing.push(need); }
    }
    if missing.is_empty() { step("the token has the permissions this setup needs (read access checked; Edit is checked when it writes)"); return Ok(()); }
    Err(format!("the token is missing: {}.\nEdit the token in the dashboard (API Tokens, the three dots, Edit), add those permissions at Edit level, and run setup again. The account must be set to your account and the zone to your domain.", missing.join(", ")))
}

fn upsert_cname(cf: &Cf, zid: &str, name: &str, content: &str) -> Result<(), String> {
    let body = json!({"type": "CNAME", "name": name, "content": content, "proxied": true});
    let ex = cf.get(&format!("/zones/{zid}/dns_records?name={name}"))?;
    match first(&ex) {
        Some(r) => cf.call("PUT", &format!("/zones/{zid}/dns_records/{}", s(&r["id"])), Some(body)).map(|_| ()),
        None => cf.call("POST", &format!("/zones/{zid}/dns_records"), Some(body)).map(|_| ()),
    }
}

pub fn deploy(token: &str, acc: &str, project: &str, web_dir: &std::path::Path) -> Result<(), String> {
    if std::env::var_os("TURBOCHAT_SKIP_DEPLOY").is_some() { println!("  - deploy skipped (TURBOCHAT_SKIP_DEPLOY)"); return Ok(()); }
    if Command::new("npx").arg("--version").output().is_err() {
        println!("  - installing Node.js (needed once, to upload the site)");
        Command::new("apt-get").args(["install", "-y", "nodejs", "npm"]).status().map_err(|e| e.to_string())?;
    }
    println!("  - uploading the site to Pages (this takes a minute)");
    let st = Command::new("npx").args(["--yes", "wrangler@4", "pages", "deploy", "public", "--project-name", project, "--branch", "main", "--commit-dirty=true"])
        .current_dir(web_dir).env("CLOUDFLARE_API_TOKEN", token).env("CLOUDFLARE_ACCOUNT_ID", acc).env("CI", "1").status().map_err(|e| e.to_string())?;
    if st.success() { Ok(()) } else { Err("wrangler could not deploy the site; run it again later or deploy from the dashboard".into()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn base64_matches_known_values() { assert_eq!(b64(b"foobar"), "Zm9vYmFy"); assert_eq!(b64(b"fo"), "Zm8="); assert_eq!(b64(b"f"), "Zg=="); }
    #[test] fn git_body_uses_web_root_and_public_output() {
        let b = git_source_body("alice/chat");
        assert_eq!(b["source"]["config"]["owner"], "alice"); assert_eq!(b["source"]["config"]["repo_name"], "chat");
        assert_eq!(b["build_config"]["root_dir"], "web"); assert_eq!(b["build_config"]["destination_dir"], "public"); assert!(b["build_config"]["build_command"].as_str().unwrap().contains("CF_PAGES_COMMIT_SHA"));
    }
    #[test] fn zone_candidates() { assert_eq!(suffixes("a.b.example.org"), ["a.b.example.org", "b.example.org", "example.org"]); }
}
