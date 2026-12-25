"""Tests for BF1942_r.exe Debugger Runner & Log Capture (src/debug_runner.js)."""

from __future__ import annotations

import json
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent


def _run_node_json(script: str) -> dict:
    proc = subprocess.run(
        ["node", "-e", script],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise AssertionError(f"Node script failed (rc={proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
    return json.loads(proc.stdout)


class TestDebugRunner(unittest.TestCase):
    def test_build_launch_args_and_extra_arg_quoting(self) -> None:
        res = _run_node_json(
            """
            const dr = require('./src/debug_runner');
            console.log(JSON.stringify({
                client: dr.buildLaunchArgs({
                    mode: 'client',
                    modName: 'MyMod',
                    levelName: 'El_Alamein',
                    gameMode: 'GPM_CQ',
                    extraArgs: '+fullscreen 0 +overlayPath "C:\\\\Temp\\\\bf42 dev"'
                }),
                dedicated: dr.buildLaunchArgs({
                    mode: 'dedicated',
                    modName: 'GCMOD',
                    levelName: 'Hoth',
                    gameMode: 'GPM_COOP'
                }),
                lastMap: dr.buildLaunchArgs({
                    mode: 'last-map',
                    modName: 'MyMod'
                }),
                overlay: dr.extractOverlayPath('+fullscreen 0 +overlayPath "C:\\\\Temp\\\\bf42 dev"')
            }));
            """
        )
        self.assertEqual(
            res["client"],
            [
                "+game", "MyMod",
                "+level", "El_Alamein",
                "+gamePlayMode", "GPM_CQ",
                "+restart", "1",
                "+hostServer", "1",
                "+fullscreen", "0",
                "+overlayPath", "C:\\Temp\\bf42 dev",
            ],
        )
        self.assertEqual(
            res["dedicated"],
            [
                "+dedicated", "1",
                "+hostServer", "1",
                "+restart", "1",
                "+game", "GCMOD",
                "+level", "Hoth",
                "+gamePlayMode", "GPM_COOP",
            ],
        )
        self.assertEqual(
            res["lastMap"],
            ["+game", "MyMod", "+restart", "1", "+hostServer", "1"],
        )
        self.assertEqual(res["overlay"], "C:\\Temp\\bf42 dev")

    def test_resolve_debugger_exe_priority_and_log_snapshots(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            game_dir = root / "GameInstall"
            mod_root = root / "DevRepo" / "src"
            (game_dir / "Mods" / "MyMod" / "Logs").mkdir(parents=True)
            (game_dir / "BF1942_r.exe").write_bytes(b"MZ")
            mod_root.mkdir(parents=True)
            (root / "DevRepo" / "BF1942_r.exe").write_bytes(b"MZ")

            # Seed an old log before snapshot
            old_log = game_dir / "Mods" / "MyMod" / "Logs" / "Debug_PC_20260101_0000_Server.log"
            old_log.write_text("old\n", encoding="utf-8")

            g_str = str(game_dir).replace("\\", "\\\\")
            m_str = str(mod_root).replace("\\", "\\\\")
            res = _run_node_json(
                f"""
                const fs = require('fs');
                const path = require('path');
                const dr = require('./src/debug_runner');

                const rModParent = dr.resolveDebuggerExe({{
                    currentModRoot: '{m_str}',
                    gameInstallPath: '{g_str}'
                }});
                const rGameOnly = dr.resolveDebuggerExe({{
                    gameInstallPath: '{g_str}'
                }});

                const logDirs = dr.discoverLogDirs('{g_str}', 'MyMod');
                const snap = dr.snapshotLogs(logDirs);
                const newLog = path.join('{g_str}', 'Mods', 'MyMod', 'Logs', 'Debug_PC_20261225_1430_Server.log');
                fs.writeFileSync(newLog, 'Engine\\\\IoFile\\\\FlatArchive.cpp(792): Assert: IoFile: test\\n', 'utf8');
                const changed = dr.findNewOrUpdatedLogs(logDirs, snap);
                const latest = dr.findLatestDebugLog(logDirs);

                console.log(JSON.stringify({{
                    rModParentSource: rModParent && rModParent.source,
                    rGameOnlySource: rGameOnly && rGameOnly.source,
                    changedCount: changed.length,
                    changedFirst: changed[0] && changed[0].name,
                    latestName: latest && latest.name
                }}));
                """
            )
            self.assertEqual(res["rModParentSource"], "mod-root-parent")
            self.assertEqual(res["rGameOnlySource"], "game-install")
            self.assertEqual(res["changedCount"], 1)
            self.assertEqual(res["changedFirst"], "Debug_PC_20261225_1430_Server.log")
            self.assertEqual(res["latestName"], "Debug_PC_20261225_1430_Server.log")

    def test_parse_real_bf1942_debug_log_format(self) -> None:
        res = _run_node_json(
            """
            const dr = require('./src/debug_runner');
            const sample = [
                'BFMainNewRend\\\\Setup.cpp(3484): Debug: BFMainNewRend: BF1942 (Ver: Thu, 29 Jan 2004)',
                'BFMainNewRend\\\\Setup.cpp(7678): Warning: BFMainNewRend: number of custom games found: 16',
                'Engine\\\\RendPCDX8\\\\PCDX8RendererInit.cpp(773): Warning: RendPCDX8: Storing monitor mode  w: 640 h: 480',
                'Engine\\\\Io\\\\Console.cpp(1497): Warning: Io: Error Mods/OtherMod/init.con (3): game.customGameFlushArchives 0',
                'Engine\\\\Io\\\\Console.cpp(1498): Warning: Io: Error Mods/OtherMod/init.con: Unknown object or method!',
                'Engine\\\\Io\\\\Console.cpp(1497): Warning: Io: Error objects/vehicles/land/myjeep/objects.con (42): ObjectTemplate.badProp 1',
                'Engine\\\\Io\\\\Console.cpp(1498): Warning: Io: Error objects/vehicles/land/myjeep/objects.con: Unknown object or method!',
                'Engine\\\\Io\\\\Console.cpp(1497): Warning: Io: Error objects/vehicles/land/myjeep/objects.con (42): ObjectTemplate.badProp 1',
                'Engine\\\\Io\\\\Console.cpp(1498): Warning: Io: Error objects/vehicles/land/myjeep/objects.con: Unknown object or method!',
                'Engine\\\\IoFile\\\\FlatArchive.cpp(792): Assert: IoFile: (success) Error loading file list',
                'WorldObjTemplBF\\\\Module.cpp(110): Warning: WorldObjTemplBF: Error: ABAmmoBar is an unknown AmmoBar.',
                'Engine\\\\RendTexture\\\\TextureManager.cpp(511): Warning: RendTexture: Error loading texture: "missing_tex"'
            ].join('\\n');

            const parsed = dr.parseDebugLog(sample, { activeMod: 'MyMod' });
            const md = dr.formatDebugLogMarkdown(parsed, { modName: 'MyMod', levelName: 'Wake', mode: 'client', exitCode: 0 });
            console.log(JSON.stringify({ parsed, md }));
            """
        )
        p = res["parsed"]
        self.assertEqual(p["filteredNoiseCount"], 2)
        self.assertEqual(p["otherModInitErrorCount"], 1)
        self.assertEqual(p["totalAsserts"], 1)
        self.assertEqual(len(p["asserts"]), 1)
        self.assertEqual(p["totalScriptErrors"], 2)
        self.assertEqual(len(p["scriptErrors"]), 1)  # deduplicated x2
        self.assertEqual(p["scriptErrors"][0]["scriptPath"], "objects/vehicles/land/myjeep/objects.con")
        self.assertEqual(p["scriptErrors"][0]["scriptLine"], 42)
        self.assertEqual(p["scriptErrors"][0]["offendingCode"], "ObjectTemplate.badProp 1")
        self.assertEqual(p["scriptErrors"][0]["reason"], "Unknown object or method!")
        self.assertEqual(p["scriptErrors"][0]["count"], 2)
        self.assertEqual(p["totalEngineErrors"], 2)
        self.assertIn("## Asserts (1 unique / 1 total)", res["md"])
        self.assertIn("objects/vehicles/land/myjeep/objects.con:42", res["md"])


if __name__ == "__main__":
    unittest.main()
