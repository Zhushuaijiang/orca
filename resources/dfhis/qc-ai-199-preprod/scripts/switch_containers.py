#!/usr/bin/env python3
"""Replace only reviewed site containers, keeping recoverable old containers.
Default: local plan validation only. --execute uses Docker and a SHA/ID-bound
preflight receipt. Build, tests, schema review and application smoke are separate.
"""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import time

SITES = {
    "qc199": {"api": "qc199-pg-qc-server", "web": "qc199-pg-qc-web", "worker": "qc199-pg-qc-batch-worker", "etl": "qc199-pg-etl", "platform": "qc199-mcp-transparent-platform"},
    "df5178": {"api": "qc-ai-qc-server-1", "web": "qc-ai-qc-web-1", "worker": "qc-ai-qc-batch-worker-1", "etl": "qc-ai-etl-1", "platform": "qc-ai-platform-server-1"},
}
IMAGE = re.compile(r"sha256:[0-9a-f]{64}\Z")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def load_plan(path, now=None):
    plan = json.loads(path.read_text())
    if plan.get("site") not in SITES or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", plan.get("releaseId", "")):
        raise ValueError("Unknown site or invalid release ID")
    if not re.fullmatch(r"[0-9a-f]{40}", plan.get("sourceCommit", "")):
        raise ValueError("Resolved source commit is required")
    if not re.fullmatch(r"[A-Za-z0-9:._-]{8,256}", plan.get("dockerDaemonId", "")):
        raise ValueError("Verified Docker daemon identity is required")
    targets = plan.get("targets", [])
    if not targets or len({t["service"] for t in targets}) != len(targets):
        raise ValueError("Empty or duplicate service selection")
    for target in targets:
        service = target["service"]
        if SITES[plan["site"]].get(service) != target.get("container"):
            raise ValueError("Container does not belong to the selected site")
        if not IMAGE.fullmatch(target.get("image", "")):
            raise ValueError("Candidate image must be pinned by immutable ID")
        old = target.get("before", {})
        if old.get("Name", "").lstrip("/") != target["container"] or not old.get("Id") or not IMAGE.fullmatch(old.get("Image", "")):
            raise ValueError("Missing original Docker inspection")
        if not isinstance(old.get("Config"), dict) or not isinstance(old["Config"].get("Env"), list) or not isinstance(old.get("HostConfig"), dict) or not old.get("NetworkSettings", {}).get("Networks"):
            raise ValueError("Incomplete original Docker runtime configuration")
        if service in {"api", "platform"}:
            health = target.get("http", {})
            expected = ["/health", "/ready"] if service == "api" else ["/health"]
            if health.get("paths") != expected or not isinstance(health.get("port"), int) or not 1 <= health["port"] <= 65535:
                raise ValueError("Verified upstream readiness port/paths required")
    web_changed = any(t["service"] == "web" for t in targets)
    upstream_changed = any(t["service"] in {"api", "platform"} for t in targets)
    if web_changed and any(t["service"] in {"api", "platform"} for t in targets[1 + next(i for i, t in enumerate(targets) if t["service"] == "web"):]):
        raise ValueError("Web must switch after its upstream services")
    if plan.get("restartWebForDns") and not upstream_changed:
        raise ValueError("Web restart needs a changed upstream")
    if upstream_changed and not web_changed and not plan.get("restartWebForDns"):
        raise ValueError("Upstream replacement requires Web DNS refresh")
    if any(t["service"] != "web" for t in targets):
        gate = plan.get("batchGate", {})
        if not all(gate.get(k) for k in ("container", "database", "user", "schema")) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", gate.get("schema", "")):
            raise ValueError("Discovered batch database gate is required")
    expected = {t["service"]: {"image": t["image"], "baselineId": t["before"]["Id"]} for t in targets}
    receipt = plan.get("preflight", {})
    binding = {k: v for k, v in plan.items() if k != "preflight"}
    if receipt.get("passed") is not True or receipt.get("sourceCommit") != plan["sourceCommit"] or receipt.get("targets") != expected or receipt.get("planDigest") != digest(binding):
        raise ValueError("Preflight receipt is not bound to this exact plan")
    engine = receipt.get("beforeEngineRevision", "")
    if not re.fullmatch(r"[0-9a-f]{64}", engine) or receipt.get("candidateEngineRevision") != engine:
        raise ValueError("Engine revision changes require the coupled maintenance release path")
    if receipt.get("expiresAt", 0) <= (time.time() if now is None else now):
        raise ValueError("Preflight receipt expired")
    return plan


class Docker:
    def cli(self, *args):
        result = subprocess.run(["docker", *args], text=True, capture_output=True)
        if result.returncode:
            raise RuntimeError("Docker command failed: " + args[0])
        return result.stdout.strip()

    def inspect(self, name):
        return json.loads(self.cli("inspect", name))[0]

    def call(self, method, path, body=None, missing=False):
        class UnixConnection(http.client.HTTPConnection):
            def connect(self):
                self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                self.sock.connect("/var/run/docker.sock")
        connection = UnixConnection("localhost", timeout=120)
        connection.request(method, "/v1.41" + path, None if body is None else json.dumps(body), {"Content-Type": "application/json"})
        response = connection.getresponse()
        raw = response.read()
        connection.close()
        if response.status == 304 or (missing and response.status == 404):
            return None
        if response.status >= 300:
            raise RuntimeError("Docker API failed: " + method + " " + path + " status=" + str(response.status))
        return json.loads(raw) if raw else None

    def gate(self, gate):
        schema = gate["schema"]
        sql = f"SELECT count(*) FROM {schema}.qc_batch_job WHERE status IN ('queued','running','pausing','cancelling'); SELECT count(*) FROM {schema}.qc_batch_item WHERE status='running'"
        result = self.cli("exec", gate["container"], "psql", "-U", gate["user"], "-d", gate["database"], "-Atc", sql)
        if result.splitlines() != ["0", "0"]:
            raise RuntimeError("QC batches are active; no switch allowed")

    def ready(self, target):
        for _ in range(90):
            state = self.inspect(target["container"])["State"]
            if not state["Running"]:
                raise RuntimeError("Candidate exited")
            try:
                if target["service"] == "web":
                    self.cli("exec", target["container"], "wget", "-qO-", "http://127.0.0.1/healthz")
                elif target.get("http"):
                    check = target["http"]
                    script = "import urllib.request;op=urllib.request.build_opener(urllib.request.ProxyHandler({}));assert all(op.open('http://127.0.0.1:" + str(check["port"]) + "'+p,timeout=5).status==200 for p in " + repr(check["paths"]) + ")"
                    self.cli("exec", target["container"], "python", "-c", script)
                if state.get("Health", {}).get("Status") != "healthy":
                    raise RuntimeError("Health check not ready")
                return
            except RuntimeError:
                time.sleep(1)
        raise RuntimeError("Candidate readiness timeout")


def endpoints(networks):
    # Preserve explicit administrator-assigned IPAM only. Never synthesize a
    # static address from IPAddress (DF-5178 dynamically allocates its addresses).
    return {name: {k: v[k] for k in ("Aliases", "Links", "DriverOpts", "IPAMConfig") if v.get(k)} for name, v in networks.items()}


def same_baseline(current, old):
    return all(current.get(k) == old.get(k) for k in ("Id", "Image", "Config", "HostConfig"))


def switch(plan, docker, journal_path=None):
    def journal(status, steps):
        if journal_path is None:
            return
        value = {"site": plan["site"], "releaseId": plan["releaseId"], "status": status,
                 "steps": [{"service": step["target"]["service"], "oldId": step["target"]["before"]["Id"],
                            "newId": step["new"], "backup": step["backup"], "phase": step.get("phase")} for step in steps]}
        temporary = journal_path.with_suffix(".pending")
        with temporary.open("w") as output:
            os.fchmod(output.fileno(), 0o600)
            json.dump(value, output, indent=2)
            output.flush(); os.fsync(output.fileno())
        temporary.replace(journal_path)
    def rollback_journal(status, steps):
        # A full filesystem must not prevent restoration of stopped services.
        try:
            journal(status, steps)
        except OSError:
            pass
    if docker.cli("info", "--format", "{{.ID}}") != plan["dockerDaemonId"]:
        raise RuntimeError("Wrong Docker daemon; no switch performed")
    targets = plan["targets"]
    protected = plan.get("protected", [])
    for target in targets:
        if not same_baseline(docker.inspect(target["container"]), target["before"]):
            raise RuntimeError("Baseline changed; rebuild/review before switching")
        if docker.inspect(target["image"])["Id"] != target["image"]:
            raise RuntimeError("Candidate image identity changed")
        backup = target["container"] + ".rollback-" + plan["releaseId"]
        if docker.call("GET", "/containers/" + backup + "/json", missing=True) is not None:
            raise RuntimeError("Rollback name already exists")
    for old in protected:
        if not same_baseline(docker.inspect(old["Id"]), old):
            raise RuntimeError("Protected runtime changed")
    if plan.get("batchGate"):
        docker.gate(plan["batchGate"])
    changed = []
    journal("switching", changed)
    try:
        for target in targets:
            if target["service"] != "web":
                docker.gate(plan["batchGate"])
            old = target["before"]
            if not same_baseline(docker.inspect(target["container"]), old):
                raise RuntimeError("Baseline changed immediately before stop")
            step = {"target": target, "new": None, "backup": target["container"] + ".rollback-" + plan["releaseId"]}
            changed.append(step)  # Register BEFORE stop/rename/create, including partial failures.
            step["phase"] = "before-stop"; journal("switching", changed)
            docker.call("POST", "/containers/" + old["Id"] + "/stop?t=60")
            docker.call("POST", "/containers/" + old["Id"] + "/rename?name=" + step["backup"])
            step["phase"] = "renamed"; journal("switching", changed)
            networks = old["NetworkSettings"]["Networks"]
            for name in networks:
                docker.call("POST", "/networks/" + name + "/disconnect", {"Container": old["Id"], "Force": False})
            config = dict(old["Config"], Image=target["image"], HostConfig=old["HostConfig"], NetworkingConfig={"EndpointsConfig": endpoints(networks)})
            step["new"] = docker.call("POST", "/containers/create?name=" + target["container"], config)["Id"]
            step["phase"] = "created"; journal("switching", changed)
            docker.call("POST", "/containers/" + step["new"] + "/start")
            docker.ready(target)
            step["phase"] = "healthy"; journal("switching", changed)
            current = docker.inspect(target["container"])
            if current["Image"] != target["image"] or current["Config"]["Env"] != old["Config"]["Env"] or current["HostConfig"] != old["HostConfig"]:
                raise RuntimeError("Candidate runtime configuration changed")
            if set(current["NetworkSettings"]["Networks"]) != set(networks):
                raise RuntimeError("Candidate network membership changed")
            for name, value in networks.items():
                if not set(value.get("Aliases") or []) <= set(current["NetworkSettings"]["Networks"][name].get("Aliases") or []):
                    raise RuntimeError("Candidate network aliases missing")
        if plan.get("restartWebForDns"):
            docker.cli("restart", SITES[plan["site"]]["web"])
            docker.ready({"service": "web", "container": SITES[plan["site"]]["web"]})
        for old in protected:
            if not same_baseline(docker.inspect(old["Id"]), old):
                raise RuntimeError("Protected runtime changed during switch")
        journal("completed", changed)
        return {"site": plan["site"], "releaseId": plan["releaseId"], "sourceCommit": plan["sourceCommit"], "services": [{"service": s["target"]["service"], "image": s["target"]["image"], "backup": s["backup"]} for s in changed]}
    except BaseException as cause:
        failures = []
        rollback_journal("rolling-back", changed)
        for step in reversed(changed):
            old, new = step["target"]["before"], step["new"]
            try:
                if new:
                    docker.call("POST", "/containers/" + new + "/stop?t=20")
                    docker.call("POST", "/containers/" + new + "/rename?name=" + step["target"]["container"] + ".failed-" + plan["releaseId"])
                    for name in list(docker.inspect(new)["NetworkSettings"]["Networks"]):
                        docker.call("POST", "/networks/" + name + "/disconnect", {"Container": new, "Force": True})
                for name, value in endpoints(old["NetworkSettings"]["Networks"]).items():
                    if name not in docker.inspect(old["Id"])["NetworkSettings"]["Networks"]:
                        docker.call("POST", "/networks/" + name + "/connect", {"Container": old["Id"], "EndpointConfig": value})
                if docker.inspect(old["Id"])["Name"].lstrip("/") != step["target"]["container"]:
                    docker.call("POST", "/containers/" + old["Id"] + "/rename?name=" + step["target"]["container"])
                docker.call("POST", "/containers/" + old["Id"] + "/start")
                docker.ready(step["target"])
                step["phase"] = "restored"; rollback_journal("rolling-back", changed)
            except BaseException:
                failures.append(step["target"]["service"])
        if any(t["service"] in {"api", "platform", "web"} for t in targets):
            try:
                docker.cli("restart", SITES[plan["site"]]["web"])
                docker.ready({"service": "web", "container": SITES[plan["site"]]["web"]})
            except BaseException:
                failures.append("web-dns")
        rollback_journal("rollback-incomplete" if failures else "rolled-back", changed)
        if failures:
            raise RuntimeError("Rollback incomplete; inspect retained containers: " + ",".join(failures)) from cause
        raise RuntimeError("Switch failed; original containers restored and readiness verified") from cause


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    plan = load_plan(args.plan)
    if not args.execute:
        print(json.dumps({"dryRun": True, "site": plan["site"], "releaseId": plan["releaseId"], "services": [t["service"] for t in plan["targets"]], "planDigest": digest({k: v for k, v in plan.items() if k != "preflight"})}))
        return
    if args.plan.stat().st_mode & 0o077:
        raise ValueError("Execution plan includes environment snapshots; require mode 0600")
    import fcntl
    lock_path = Path("/opt/yiai/.qc-ai-release-" + plan["site"] + ".lock")
    lock_file = os.fdopen(os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600), "w")
    with lock_file:
        try:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("Another release owns this site; no switch performed") from error
        result = switch(plan, Docker(), args.plan.parent / "switch-journal.json")
    output = args.plan.parent / "switch-result.json"
    output.write_text(json.dumps(result, indent=2) + "\n")
    output.chmod(0o600)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
