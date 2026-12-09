"""Optional real-nginx checks: set RE3D_TEST_NGINX to the nginx executable."""

import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "src/modules/fullpageos/filesystem/opt/mconfig"
spec = importlib.util.spec_from_file_location("nginx_auth", ASSETS / "auth_server.py")
auth = importlib.util.module_from_spec(spec)
spec.loader.exec_module(auth)


class Backend(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?")[0] in ("/telemetry", "/active-gcode"):
            body = json.dumps([self.path, self.headers.get("Origin"),
                               self.headers.get("Upgrade"), self.headers.get("Connection")]).encode()
        else:
            body = (f"<html><body>backend {self.path}</body></html>" if self.path == "/"
                    else "backend " + self.path).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html" if self.path == "/" else "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


@unittest.skipUnless(os.environ.get("RE3D_TEST_NGINX") and shutil.which("openssl"),
                     "Set RE3D_TEST_NGINX and provide openssl for proxy integration tests")
class NginxAuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix="re3d-nginx-")
        cls.addClassCleanup(cls.directory.cleanup)
        cls.work = Path(cls.directory.name)
        cls.auth = auth.ThreadingHTTPServer(("127.0.0.1", 0), auth.AuthHandler)
        cls.auth.state = auth.AuthState(cls.work / "password.json")
        cls.backend = ThreadingHTTPServer(("127.0.0.1", 0), Backend)
        for server in (cls.auth, cls.backend):
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            cls.addClassCleanup(cls.stop_server, server, thread)
        ports = []
        sockets = []
        for _ in range(4):
            sock = socket.socket()
            sock.bind(("127.0.0.1", 0))
            sockets.append(sock)
            ports.append(sock.getsockname()[1])
        for sock in sockets:
            sock.close()
        cls.http, cls.https, cls.config_http, cls.config_https = ports
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                        "-days", "1", "-subj", "/CN=localhost",
                        "-keyout", str(cls.work / "tls.key"),
                        "-out", str(cls.work / "tls.crt")],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        (cls.work / "logs").mkdir()
        (cls.work / "temp").mkdir()
        (cls.work / "html").mkdir()
        (cls.work / "html/index.html").write_text("<html><body>printer interface</body></html>")
        (cls.work / "html/digital-twin").mkdir()
        (cls.work / "html/digital-twin/index.html").write_text("<html><body>Digital Twin</body></html>")
        (cls.work / "re3d-digital-twin.d").mkdir()

        def adapt(text):
            return (text.replace("/etc/nginx/re3d-auth/", cls.work.as_posix() + "/")
                    .replace("/etc/nginx/re3d-digital-twin.d/", cls.work.as_posix() + "/re3d-digital-twin.d/")
                    .replace("/etc/re3d-auth/", cls.work.as_posix() + "/")
                    .replace("127.0.0.1:8090", f"127.0.0.1:{cls.auth.server_port}")
                    .replace("127.0.0.1:8085", f"127.0.0.1:{cls.backend.server_port}")
                    .replace("listen 443 ssl", f"listen {cls.https} ssl")
                    .replace("listen 8081;", f"listen {cls.config_http};")
                    .replace("listen 8443 ssl", f"listen {cls.config_https} ssl")
                    .replace("$re3d_tls_port 443;", f"$re3d_tls_port {cls.https};")
                    .replace("$re3d_tls_port 8443;", f"$re3d_tls_port {cls.config_https};")
                    .replace("default 8081;", f"default {cls.config_http};")
                    .replace("https 8443;", f"https {cls.config_https};"))

        for name in ("common", "mainsail", "configurator", "maps"):
            (cls.work / f"{name}.conf").write_text(adapt((ASSETS / f"nginx/{name}.conf").read_text()))
        twin = (ASSETS / "nginx/digital-twin.conf").read_text()
        (cls.work / "re3d-digital-twin.d/viewer.conf").write_text(twin
            .replace("/opt/re3d-digital-twin/www", (cls.work / "html").as_posix())
            .replace("127.0.0.1:8765", f"127.0.0.1:{cls.backend.server_port}"))
        build = (ROOT / "src/modules/fullpageos/start_chroot_script").read_text()
        main = re.search(r"cat >/etc/nginx/sites-available/mainsail <<EOF\n(.*?)\nEOF",
                         build, re.S)[1].replace("\\$", "$")
        main = main.replace("listen 80 default_server;", f"listen {cls.http} default_server;\n"
                            f"include {cls.work.as_posix()}/mainsail.conf;")
        main = re.sub(r"root /home/.*?/mainsail;", f"root {cls.work.as_posix()}/html;", main)
        main = main.replace("/var/log/nginx/", cls.work.as_posix() + "/logs/")
        upstreams = "\n".join(f"upstream {name} {{ server 127.0.0.1:{cls.backend.server_port}; }}"
                              for name in ("apiserver", "mjpgstreamer1", "mjpgstreamer2",
                                           "mjpgstreamer3", "mjpgstreamer4"))
        temp_paths = "".join(f"{name}_temp_path {cls.work.as_posix()}/temp/{name};\n"
                             for name in ("client_body", "proxy", "fastcgi", "uwsgi", "scgi"))
        config = (f"daemon off;\nmaster_process on;\npid {cls.work.as_posix()}/nginx.pid;\n"
                  f"error_log {cls.work.as_posix()}/logs/error.log;\n"
                  "events {}\nhttp {\ntypes { text/html html; }\n" + upstreams +
                  f"\naccess_log {cls.work.as_posix()}/logs/access.log;\n" + temp_paths +
                  "\nmap $http_upgrade $connection_upgrade { default upgrade; '' close; }\n" +
                  (cls.work / "maps.conf").read_text() + main +
                  "\n" + (cls.work / "configurator.conf").read_text() + "\n}\n")
        (cls.work / "nginx.conf").write_text(config)
        command = [os.environ["RE3D_TEST_NGINX"], "-e", str(cls.work / "logs/error.log"),
                   "-p", str(cls.work) + os.sep,
                   "-c", str(cls.work / "nginx.conf")]
        check = subprocess.run(command + ["-t"], capture_output=True, text=True)
        if check.returncode:
            raise RuntimeError(check.stderr)
        cls.log = (cls.work / "nginx-output.log").open("w")
        cls.addClassCleanup(cls.log.close)
        cls.process = subprocess.Popen(command, stdout=cls.log, stderr=cls.log)
        cls.addClassCleanup(cls.stop_nginx, command)
        for _ in range(100):
            if cls.process.poll() is not None:
                raise RuntimeError((cls.work / "nginx-output.log").read_text())
            try:
                with socket.create_connection(("127.0.0.1", cls.http), timeout=.1):
                    break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("nginx did not start")

    @staticmethod
    def stop_server(server, thread):
        server.shutdown()
        server.server_close()
        thread.join()

    @classmethod
    def stop_nginx(cls, command):
        if cls.process.poll() is None:
            subprocess.run(command + ["-s", "quit"], capture_output=True, timeout=5)
            cls.process.wait(timeout=10)

    def setUp(self):
        with self.auth.state.lock:
            self.auth.state.save(None)
            self.auth.state.attempts.clear()

    def request(self, port, path="/", data=None, cookie="", local=False, **headers):
        use_tls = port in (self.https, self.config_https)
        options = {"timeout": 5, "source_address": ("127.0.0.1" if local else "127.0.0.2", 0)}
        if use_tls:
            options["context"] = ssl._create_unverified_context()
        constructor = http.client.HTTPSConnection if use_tls else http.client.HTTPConnection
        connection = constructor("127.0.0.1", port, **options)
        self.addCleanup(connection.close)
        values = {"Host": f"localhost:{port}", "Cookie": cookie,
                  "Origin": f'{"https" if use_tls else "http"}://localhost:{port}',
                  "Content-Type": "application/json"}
        values.update(headers)
        connection.request("POST" if data is not None else "GET", path,
                           json.dumps(data) if data is not None else None, values)
        response = connection.getresponse()
        return response.status, response.read(), dict(response.getheaders())

    def enable(self):
        response = self.request(self.https, "/auth/password", {"new": "long test password"})
        self.assertEqual(response[0], 200, response)
        return response[2]["Set-Cookie"].split(";")[0]

    def test_off_does_not_force_either_interface_to_https(self):
        for port in (self.http, self.config_http):
            status, _, headers = self.request(port)
            self.assertEqual(status, 200)
            self.assertNotIn("Location", headers)
            self.assertEqual(self.request(port, "/auth/kiosk-client.js")[0], 200)

    def test_fresh_image_defaults_to_off_with_http_and_no_saved_credentials(self):
        state = self.auth.state.path
        state.unlink()
        self.auth.state = auth.AuthState(state)
        for port in (self.http, self.config_http):
            status, _, headers = self.request(port)
            self.assertEqual(status, 200)
            self.assertNotIn("Location", headers)
            status, body, _ = self.request(port, "/auth/status")
            self.assertEqual(status, 200)
            settings = json.loads(body)
            self.assertEqual(settings["mode"], "off")
            self.assertFalse(settings["enabled"])
            self.assertFalse(settings["has_pin"])
            self.assertFalse(settings["reboot_required"])
            self.assertFalse(settings["local"])
        self.assertFalse(state.exists())

    def test_basic_allows_http_on_both_interfaces_and_keeps_kiosk_bypass(self):
        self.enable()
        for port in (self.http, self.config_http):
            response = self.request(port)
            self.assertEqual(response[0], 302)
            self.assertEqual(response[2]["Location"], f"http://localhost:{port}/auth/login")
            self.assertEqual(response[2]["Cache-Control"], "no-store")
            self.assertEqual(self.request(port, "/auth/login")[0], 200)
            self.assertEqual(self.request(port, "/auth/settings")[0], 200)
            login = self.request(port, "/auth/login", {"password": "long test password"})
            self.assertEqual(login[0], 200)
            self.assertNotIn("Secure", login[2]["Set-Cookie"])
            cookie = login[2]["Set-Cookie"].split(";")[0]
            for other in (self.http, self.config_http):
                self.assertEqual(self.request(other, cookie=cookie)[0], 200)
            self.assertEqual(self.request(port, local=True)[0], 200)

    def test_turning_basic_auth_off_opens_http_without_reloading_nginx(self):
        self.enable()
        self.assertEqual(self.request(self.http)[0], 302)
        self.assertEqual(self.request(self.http, "/auth/password",
                                      {"current": "long test password", "disable": True})[0], 200)
        self.assertEqual(self.request(self.http)[0], 200)
        self.assertEqual(self.request(self.config_http)[0], 200)

    def test_security_forms_use_https_even_when_off_and_do_not_trust_forwarded_client_headers(self):
        for port, target in ((self.http, self.https), (self.config_http, self.config_https)):
            for path in ("/auth/settings", "/auth/login", "/auth/settings?return=/"):
                status, _, headers = self.request(port, path, **{
                    "X-Forwarded-Proto": "https", "X-Re3D-HTTPS-Origin": "https://attacker.example"})
                self.assertEqual(status, 307)
                self.assertEqual(headers["Location"], f"https://localhost:{target}{path}")
            self.assertEqual(self.request(port, "/auth/password", {"new": "password"})[0], 426)
        self.assertIsNone(self.auth.state.record)

    def test_basic_to_lockdown_settings_upgrade_before_credentials(self):
        self.enable()
        for port, target in ((self.http, self.https), (self.config_http, self.config_https)):
            path = "/auth/settings?mode=lockdown"
            status, _, headers = self.request(port, path)
            self.assertEqual(status, 307)
            self.assertEqual(headers["Location"], f"https://localhost:{target}{path}")
            self.assertEqual(self.request(port, "/auth/password", {
                "current": "long test password", "mode": "lockdown", "pin": "1234"})[0], 426)
        self.assertEqual(self.auth.state.mode, "basic")

    def test_switching_between_basic_and_lockdown_updates_http_policy_without_nginx_reload(self):
        self.enable()
        login = self.request(self.http, "/auth/login", {"password": "long test password"})
        cookie = login[2]["Set-Cookie"].split(";")[0]
        with patch.object(auth, "lockdown_readiness", return_value={"ready": True}):
            self.assertEqual(self.request(self.https, "/auth/password", {
                "current": "long test password", "mode": "lockdown", "pin": "1234"})[0], 200)
        self.assertEqual(self.request(self.http, cookie=cookie)[0], 307)
        self.assertEqual(self.request(self.http, "/auth/login", {"password": "long test password"})[0], 426)
        self.assertEqual(self.request(self.https, "/auth/password", {
            "current": "wrong", "mode": "basic"})[0], 403)
        self.assertEqual(self.auth.state.mode, "lockdown")
        self.assertEqual(self.request(self.https, "/auth/password", {
            "current": "long test password", "mode": "basic"})[0], 200)
        self.assertEqual(self.request(self.http, cookie=cookie)[0], 302)
        with patch.object(auth.time, "monotonic", return_value=time.monotonic() + 61):
            login = self.request(self.http, "/auth/login", {"password": "long test password"})
        self.assertEqual(login[0], 200)
        cookie = login[2]["Set-Cookie"].split(";")[0]
        self.assertEqual(self.request(self.http, cookie=cookie)[0], 200)
        self.assertEqual(self.request(self.config_http, cookie=cookie)[0], 200)

    def test_both_interfaces_and_proxy_paths_require_password(self):
        cookie = self.enable()
        for port, paths in ((self.https, ("/", "/index.html", "/server/info", "/websocket",
                                         "/webcam/", "/webcam2/", "/webcam3/", "/webcam4/")),
                            (self.config_https, ("/", "/cgi-bin/set_display_mode.sh"))):
            for path in paths:
                with self.subTest(port=port, path=path):
                    status, _, headers = self.request(port, path, **{"X-Real-IP": "127.0.0.1"})
                    self.assertEqual(status, 302)
                    self.assertEqual(headers["Location"], f"https://localhost:{port}/auth/login")
                    self.assertEqual(self.request(port, path, cookie=cookie)[0], 200)
                    self.assertEqual(self.request(port, path, local=True)[0], 200)
        self.assertEqual(self.request(self.https, "/_re3d_auth")[0], 404)

    def test_bundled_lato_is_available_before_login_on_both_interfaces(self):
        self.enable()
        font = (ASSETS / "www/fonts/Lato-Regular.ttf").read_bytes()
        for port in (self.http, self.https, self.config_http, self.config_https):
            with self.subTest(port=port):
                status, body, headers = self.request(port, "/auth/fonts/Lato-Regular.ttf")
                self.assertEqual(status, 200)
                self.assertEqual(body, font)
                self.assertEqual(headers["Content-Type"], "font/ttf")
                self.assertNotIn("Set-Cookie", headers)
                self.assertEqual(self.request(port)[0], 302)

    def test_digital_twin_uses_mainsail_auth_and_proxies_only_same_origin(self):
        secure_cookie = self.enable()
        for port in (self.http, self.https):
            if port == self.http:
                status, _, headers = self.request(port, "/auth/login", {"password": "long test password"})
                self.assertEqual(status, 200)
                cookie = headers["Set-Cookie"].split(";")[0]
            else:
                cookie = secure_cookie
            self.assertEqual(self.request(port, "/digital-twin/")[0], 302)
            status, body, _ = self.request(port, "/digital-twin/", cookie=cookie)
            self.assertEqual(status, 200)
            self.assertIn(b"Digital Twin", body)
            for path in ("/telemetry", "/active-gcode?job=print%2F1"):
                with self.subTest(port=port, path=path):
                    route = "/digital-twin" + path
                    self.assertEqual(self.request(port, route, Upgrade="websocket")[0], 302)
                    for origin in ("", "https://other.example"):
                        self.assertEqual(self.request(port, route, cookie=cookie, Origin=origin,
                                                      Upgrade="websocket")[0], 403)
                    status, body, _ = self.request(port, route, cookie=cookie, Upgrade="websocket")
                    self.assertEqual(status, 200)
                    self.assertEqual(json.loads(body),
                                     [path, "http://re3d-digital-twin.local", "websocket", "upgrade"])
            self.assertEqual(self.request(port, "/digital-twin/xy-jog", cookie=cookie)[0], 404)

    def test_login_change_disable_and_local_management_through_nginx(self):
        self.enable()
        self.assertEqual(self.request(self.http, "/auth/password", {"disable": True}, local=True)[0], 403)
        login = self.request(self.https, "/auth/login", {"password": "long test password"})
        self.assertEqual(login[0], 200)
        cookie = login[2]["Set-Cookie"].split(";")[0]
        self.assertIn("Secure", login[2]["Set-Cookie"])
        change = self.request(self.config_https, "/auth/password",
                              {"current": "long test password", "new": "a different password"},
                              cookie=cookie)
        self.assertEqual(change[0], 200)
        self.assertEqual(self.request(self.https, cookie=cookie)[0], 302)
        self.assertEqual(self.request(self.http, "/auth/password",
                                      {"current": "a different password", "disable": True},
                                      local=True)[0], 200)
        self.assertEqual(self.request(self.https)[0], 200)

    def test_preserving_scheme_and_host_when_opening_configurator(self):
        for port, target, scheme in ((self.https, self.config_https, "https"),
                                     (self.http, self.config_http, "http")):
            response = self.request(port, "/configurator/", local=True)
            self.assertEqual(response[0], 302)
            self.assertEqual(response[2]["Location"], f"{scheme}://localhost:{target}/")

    def test_auth_failure_does_not_open_interfaces(self):
        self.enable()
        self.assertEqual(self.request(self.https, cookie="re3d_session=not-a-session")[0], 302)
        with patch.object(auth.AuthHandler, "do_GET",
                          lambda handler: handler.reply(500, {"error": "Service failure"})):
            self.assertEqual(self.request(self.https)[0], 500)
            self.assertEqual(self.request(self.http)[0], 500)

    def test_lockdown_removes_local_bypass_and_pin_cannot_authenticate_remotely(self):
        with patch.object(auth, "lockdown_readiness", return_value={"ready": True}):
            enabled = self.request(self.https, "/auth/password",
                                   {"new": "admin test password", "mode": "lockdown", "pin": "1234"})
        self.assertEqual(enabled[0], 200)
        admin = enabled[2]["Set-Cookie"].split(";")[0]
        for port, target in ((self.http, self.https), (self.config_http, self.config_https)):
            for path in ("/", "/auth/status"):
                status, _, headers = self.request(port, path, cookie=admin, **{
                    "X-Forwarded-Proto": "https", "X-Real-IP": "127.0.0.1"})
                self.assertEqual(status, 307)
                self.assertEqual(headers["Location"], f"https://localhost:{target}{path}")
        self.assertEqual(self.request(self.http, local=True)[0], 302)
        self.assertEqual(self.request(self.http, cookie=admin, local=True)[0], 302)
        self.assertEqual(self.request(self.https, cookie=admin)[0], 200)
        self.assertEqual(self.request(self.https, "/auth/pin", {"pin": "1234"})[0], 403)
        pin = self.request(self.http, "/auth/pin", {"pin": "1234"}, local=True)
        self.assertEqual(pin[0], 200)
        token = pin[2]["Set-Cookie"].split(";")[0]
        for port in (self.http, self.config_http):
            status, body, _ = self.request(port, cookie=token, local=True)
            self.assertEqual(status, 200)
            self.assertIn(b'/auth/kiosk-client.js', body)
        self.assertEqual(self.request(self.https, cookie=token)[0], 302)
        self.assertEqual(self.request(self.http, "/auth/lock", {}, cookie=token, local=True)[0], 200)
        self.assertEqual(self.request(self.http, cookie=token, local=True)[0], 302)


if __name__ == "__main__":
    unittest.main()
