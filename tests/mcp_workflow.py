"""Exercise the actual PermitKit stdio interface and inspect its editable Office output."""

import argparse
import asyncio
import base64
import copy
import json
import os
import plistlib
import tempfile
import unicodedata
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree
from zipfile import ZipFile


VERSION = "2025-11-25"
CLIENT_INFO = {"name": "PermitKit integration test", "version": "1"}
POINTS = [[123.84, 24.325], [123.878, 24.325], [123.878, 24.366], [123.84, 24.366]]


class Client:
    def __init__(self, process):
        self.process = process
        self.next_id = 1

    async def send(self, value):
        self.process.stdin.write((json.dumps(value, ensure_ascii=False) + "\n").encode())
        await self.process.stdin.drain()

    async def request(self, method, params=None):
        request_id = self.next_id
        self.next_id += 1
        await self.send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}})
        data = await asyncio.wait_for(self.process.stdout.readline(), timeout=90)
        assert data, f"PermitKit terminated before replying to {method}"
        reply = json.loads(data)
        assert reply.get("jsonrpc") == "2.0" and reply.get("id") == request_id, reply
        return reply

    async def result(self, method, params=None):
        reply = await self.request(method, params)
        assert "error" not in reply, reply.get("error")
        return reply["result"]

    async def handshake(self):
        hello = await self.result("initialize", {
            "protocolVersion": VERSION, "clientInfo": CLIENT_INFO, "capabilities": {},
        })
        assert hello["protocolVersion"] == VERSION and "tools" in hello["capabilities"], hello
        await self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        assert await self.result("ping") == {}

    async def call(self, name, arguments):
        reply = await self.result("tools/call", {"name": name, "arguments": arguments})
        assert not reply.get("isError"), reply
        first_text = next(item["text"] for item in reply["content"] if item["type"] == "text")
        result = json.loads(first_text)
        assert reply["structuredContent"] == result
        return result, reply["content"]


@asynccontextmanager
async def session(executable, root):
    env = dict(os.environ, PARKMIT_TEST_HOME=str(root / "library"), PARKMIT_TEST_LIVE_GSI="0",
               PERMITKIT_OFFLINE="1", PERMITKIT_OUTPUT_DIR=str(root / "projects"),
               PERMITKIT_PHOTO_DIR=str(root / "photos"))
    env.pop("PARKMIT_TEST_SCRIPT", None)
    process = await asyncio.create_subprocess_exec(
        str(executable), "--mcp", cwd=root, env=env, stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE, limit=64 * 1024 * 1024,
    )
    try:
        yield Client(process)
        process.stdin.close()
        assert await asyncio.wait_for(process.wait(), timeout=10) == 0, process.returncode
        assert not await process.stdout.read(), "Unexpected trailing bytes on MCP stdout"
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()


def complete_plan(office_id, photo):
    applicant = {"name": "申請 太郎", "org": "試験研究室", "address": "試験住所",
                 "phone": "000-0000-0000", "email": "applicant@example.invalid"}
    return {
        "title": "2026年度_西表石垣国立公園_MCP動作検証",
        "parks": ["NP035"],
        "sites": [{"name": "西表島の確認地点", "park": "NP035", "points": POINTS,
                   "parkOffice": office_id, "photos": [{"path": str(photo), "caption": "地点写真の検証"}]}],
        "info": {"start": "2027-03-01", "end": "2027-03-08", "fileDate": "2027-01-15",
                 "purpose": "西表石垣国立公園におけるシダ植物相の調査",
                 "place": "沖縄県八重山郡竹富町（西表島）", "habitat": "渓流周辺の照葉樹林",
                 "quantity": "1種につき1個体から葉を1枚採取する。", "method": "成熟した個体から葉を採取する。",
                 "qualification": "researcher", "impact": "必要な部位のみ少量採取する。", "related": "該当しない。"},
        "species": [{"name": "マツバラン"}],
        "applicant": applicant, "collectors": [applicant], "samePerson": False,
        "contact": {**applicant, "name": "担当 花子", "email": "contact@example.invalid"},
        "recipients": [{"office": office_id, "addressee": "試験環境事務所長"}],
    }


def xml_text(archive, entries):
    return unicodedata.normalize("NFC", "".join(
        "".join(ElementTree.fromstring(archive.read(name)).itertext()) for name in entries
    ))


def verify_outputs(outcome, content, plan, destination):
    assert outcome["status"] == "exported", outcome
    office_files = [item for item in outcome["artifacts"] if Path(item["path"]).suffix in {".docx", ".xlsx", ".pptx"}]
    assert len(office_files) == 9, office_files
    links = {item["uri"] for item in content if item["type"] == "resource_link"}
    paths = [Path(item["path"]).resolve() for item in office_files]
    assert {suffix: sum(path.suffix == suffix for path in paths)
            for suffix in (".docx", ".xlsx", ".pptx")} == {".docx": 3, ".xlsx": 3, ".pptx": 3}
    assert all(path.is_relative_to(destination) for path in paths) and len(set(paths)) == 9
    for item, path in zip(office_files, paths):
        uri = item["uri"]
        resource = urlsplit(uri)
        assert uri in links and resource.scheme == "file" and Path(unquote(resource.path)).samefile(path)
        with ZipFile(path) as office:
            assert office.testzip() is None
            if path.suffix == ".docx":
                text = xml_text(office, ["word/document.xml"])
                assert plan["info"]["quantity"] in text and plan["info"]["purpose"] in text and "マツバラン" in text
            elif path.suffix == ".xlsx":
                assert "マツバラン" in xml_text(office, ["xl/worksheets/sheet1.xml"])
            else:
                slides = [name for name in office.namelist() if name.startswith("ppt/slides/slide") and name.endswith(".xml")]
                text = xml_text(office, slides)
                assert plan["sites"][0]["name"] in text and "地点写真の検証" in text
    emails = outcome["emailDrafts"]
    assert len(emails) == 2 and all(
        plan["title"] in draft["subject"] and "担当 花子" in draft["body"] and "申請 太郎" in draft["body"]
        for draft in emails
    ), emails
    project = Path(outcome["projectPath"]).resolve()
    assert project.is_relative_to(destination) and project.is_file(), project
    document = json.loads(project.read_text())
    assert document["title"] == plan["title"] and document["parks"] == ["NP035"]
    assert document["sites"][0]["photos"] and document["info"]["quantity"] == plan["info"]["quantity"]
    return office_files


async def run(executable):
    # The regular UI is protected by this restriction even if invoked against an older app without --mcp.
    with (executable.parent.parent / "Info.plist").open("rb") as stream:
        assert plistlib.load(stream)["CFBundleIdentifier"] == "jp.parkmit.qa", "Pass the isolated PermitKitQA.app executable"
    with tempfile.TemporaryDirectory(prefix="permitkit-mcp-test-") as temp:
        root = Path(temp).resolve()
        destination = root / "projects"
        photo_dir = root / "photos"
        photo_dir.mkdir()
        destination.mkdir()
        photo = photo_dir / "地点写真.png"
        photo.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAAHUlEQVR4nGNgEFAwcAhIKGiYsGDDgQsPPjCMbAEAcLJ4ARHTrnUAAAAASUVORK5CYII="))
        async with session(executable, root) as client:
            meta = {"io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": CLIENT_INFO}
            modern = await client.result("server/discover", {"_meta": meta})
            assert "2026-07-28" in modern["supportedVersions"] and modern["resultType"] == "complete"
            lookup = await client.result("tools/call", {
                "_meta": meta, "name": "search_catalog", "arguments": {"kind": "parks", "query": "西表"},
            })
            assert lookup["structuredContent"]["matches"][0]["park_id"] == "NP035"
            await client.handshake()
            tools = (await client.result("tools/list"))["tools"]
            names = {tool["name"] for tool in tools}
            assert {"search_catalog", "prepare_application", "export_application"} <= names
            assert all(tool["inputSchema"]["type"] == "object" for tool in tools)
            assert (await client.request("unsupported-method"))["error"]["code"] == -32601
            unknown = await client.request("tools/call", {"name": "unsupported-tool", "arguments": {}})
            assert "error" in unknown or unknown["result"].get("isError") is True, unknown
            parks, _ = await client.call("search_catalog", {"kind": "parks", "query": "西表"})
            assert any(park["park_id"] == "NP035" for park in parks["matches"]), parks
            plants, _ = await client.call("search_catalog", {"kind": "species", "query": "マツバラン", "park": "NP035"})
            assert "マツバラン" in json.dumps(plants["matches"], ensure_ascii=False), plants
            offices, _ = await client.call("search_catalog", {"kind": "offices", "park": "NP035", "query": "西表"})
            park_office = next(item for item in offices["matches"] if item.get("jurisdiction") == "西表島")
            plan = complete_plan(park_office["office_id"], photo)
            incomplete, _ = await client.call("prepare_application", {"plan": {"title": plan["title"]}})
            assert not incomplete["ready"] and incomplete["issues"] and not list(destination.iterdir())
            rejected = await client.request("tools/call", {
                "name": "export_application", "arguments": {"plan": {"title": plan["title"]}},
            })
            outcome = rejected.get("result", {})
            assert "error" in rejected or outcome.get("isError") or outcome["structuredContent"]["ready"] is False
            assert not list(destination.iterdir()), "Incomplete plan created project files"
            outside_photo = root / "テスト画像.png"
            outside_photo.write_bytes(photo.read_bytes())
            linked_photo = photo_dir / "リンク.png"
            linked_photo.symlink_to(outside_photo)
            linked = copy.deepcopy(plan)
            linked["sites"][0]["photos"][0]["path"] = str(linked_photo)
            blocked, _ = await client.call("prepare_application", {"plan": linked})
            assert not blocked["ready"] and any("photos" in issue["field"] for issue in blocked["issues"]), blocked
            impossible_date = copy.deepcopy(plan)
            impossible_date["info"]["start"] = "2027-02-30"
            invalid, _ = await client.call("prepare_application", {"plan": impossible_date})
            assert not invalid["ready"] and invalid["issues"], invalid
            outside = copy.deepcopy(plan)
            outside["sites"][0]["points"] = [[0, 0], [0.01, 0], [0.01, 0.01]]
            unmatched, _ = await client.call("prepare_application", {"plan": outside})
            assert not unmatched["ready"] and not unmatched["permits"], unmatched
            prepared, _ = await client.call("prepare_application", {"plan": plan})
            assert prepared["ready"] and not prepared["issues"], prepared
            assert {d["kind"] for d in prepared["permits"]} == {"forest", "special", "protection"}
            named_place = copy.deepcopy(plan)
            del named_place["sites"][0]["parkOffice"], named_place["recipients"]
            inferred, _ = await client.call("prepare_application", {"plan": named_place})
            assert inferred["ready"] and inferred["derived"]["offices"][0]["office"] == park_office["office_id"], inferred
            assert inferred["derived"]["addressees"] == [{"office": park_office["office_id"], "addressee": "九州環境局長"}]
            # A mailing address provided for Iriomote is not the office for a second site on Ishigaki.
            islands = copy.deepcopy(plan)
            islands["sites"].append({
                "name": "石垣島 調査地点", "park": "NP035", "kinds": ["protection"],
                "points": [[124.19715, 24.43460], [124.19725, 24.43460], [124.19720, 24.43470]],
            })
            unresolved_office, _ = await client.call("prepare_application", {"plan": islands})
            assert not any(o["selected"] and o["office_id"] == park_office["office_id"]
                           for o in unresolved_office["sites"][1]["offices"]), "Iriomote office applied to Ishigaki"
            east_offices, _ = await client.call("search_catalog", {"kind": "offices", "park": "NP035", "query": "石垣自然保護官"})
            east_id = east_offices["matches"][0]["office_id"]
            islands["sites"][1]["parkOffice"] = east_id
            islands["species"].append({"name": "試験植物", "sites": ["石垣島 調査地点"]})
            split, _ = await client.call("prepare_application", {"plan": islands})
            protected = {item["office"]: item["speciesCount"] for item in split["permits"] if item["kind"] == "protection"}
            assert split["ready"] and len(split["permits"]) == 4 and protected == {park_office["office_id"]: 1, east_id: 2}, split
            undecided = {"parks": ["NP013"], "sites": [{"name": "区分未定の照合地点", "park": "NP013",
                         "points": [[138.79260, 36.75659], [138.79263, 36.75659], [138.79262, 36.75661]]}]}
            unresolved, _ = await client.call("prepare_application", {"plan": undecided})
            assert any(issue["field"] == "sites[0].kinds" for issue in unresolved["issues"]), unresolved
            assert not list(destination.iterdir()), "Preview must not write a project"
            cancelled_args = {"plan": plan, "requestId": str(uuid.uuid4())}
            await client.send({"jsonrpc": "2.0", "id": "cancel-export", "method": "tools/call",
                               "params": {"name": "export_application", "arguments": cancelled_args}})
            await client.send({"jsonrpc": "2.0", "method": "notifications/cancelled",
                               "params": {"requestId": "cancel-export"}})
            # Tools execute serially. When this lookup returns, the cancelled export has fully unwound.
            await client.call("search_catalog", {"kind": "parks", "query": "西表"})
            assert not list(destination.iterdir()), "Cancelled export published or left a staging folder"
            async with session(executable, root) as disconnected:
                await disconnected.handshake()
                await disconnected.send({"jsonrpc": "2.0", "id": 20, "method": "tools/call",
                                         "params": {"name": "export_application", "arguments": cancelled_args}})
            assert not list(destination.iterdir()), "Disconnected client published an export"
            request = {"plan": plan, "requestId": str(uuid.uuid4())}
            exported, content = await client.call("export_application", request)
            artifacts = verify_outputs(exported, content, plan, destination)
            book = next(item for item in artifacts if item["path"].endswith(".xlsx"))
            resource = (await client.result("resources/read", {"uri": book["uri"]}))["contents"][0]
            assert base64.b64decode(resource["blob"], validate=True) == Path(book["path"]).read_bytes()
            assert "error" in await client.request("resources/read", {"uri": photo.as_uri()})
            book_path = Path(book["path"])
            before = book_path.stat()
            with book_path.open("r+b") as stream:
                first = stream.read(1)
                stream.seek(0)
                stream.write(b"X")
            os.utime(book_path, ns=(before.st_atime_ns, before.st_mtime_ns))
            assert "error" in await client.request("resources/read", {"uri": book["uri"]}), "Edited resource leaked"
            with book_path.open("r+b") as stream:
                stream.write(first)
        project_file = Path(exported["projectPath"])
        project_id = json.loads(project_file.read_text())["id"]
        history_record = root / "library" / "History" / (project_id + ".json")
        # Simulate interruption between publishing the directory and recording it in Recents.
        history_record.unlink()
        (project_file.parent.parent / "継続調査のメモ.txt").write_text("次年度の準備")
        async with session(executable, root) as client:
            await client.handshake()
            replay, _ = await client.call("export_application", request)
            assert replay["projectPath"] == exported["projectPath"] and replay["artifacts"] == exported["artifacts"]
            assert Path(json.loads(history_record.read_text())["path"]).samefile(project_file)
            continued = copy.deepcopy(plan)
            for key in ("applicant", "collectors", "contact", "samePerson"):
                del continued[key]
            continued.update(title="2027年度_継続調査", reusePeopleFrom=plan["title"])
            del continued["sites"][0]["points"]
            continued["sites"][0]["reuseBoundaryFrom"] = {"project": plan["title"], "site": plan["sites"][0]["name"]}
            preview, _ = await client.call("prepare_application", {"plan": continued})
            assert preview["ready"] and preview["permits"] == prepared["permits"], preview
            preview_text = json.dumps(preview, ensure_ascii=False)
            assert all(value not in preview_text for person in (plan["applicant"], plan["contact"])
                       for value in (person["name"], person["email"], person["address"])), "Preview exposed saved personnel details"
            continued["sites"][0]["reuseBoundaryFrom"]["site"] = "登録のない地点"
            missing_site, _ = await client.call("export_application", {"plan": continued})
            assert not missing_site["ready"] and missing_site["issues"] and not missing_site.get("artifacts"), missing_site
            changed = copy.deepcopy(request)
            changed["plan"]["info"]["quantity"] = "2個体"
            conflict = await client.request("tools/call", {"name": "export_application", "arguments": changed})
            assert "error" in conflict or conflict["result"].get("isError"), conflict
            assert len(list(destination.rglob("project.permitkit"))) == 1
            assert len(list(destination.rglob("*.docx"))) == 3
        print("PASS: MCP lookup, missing facts, GIS classification, editable Office artifacts, email drafts, resource access and restart/retry")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path, help="Path to PermitKitQA.app/Contents/MacOS/PermitKit")
    asyncio.run(run(parser.parse_args().executable.resolve()))
