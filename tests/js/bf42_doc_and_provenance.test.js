"use strict";

/**
 * Pure Node.js unit, provenance, and vanilla-corpus test suite for:
 * - `src/validator/doc_engine.js` & `Scripts/tools/bf42_doc.js` (ported from `tests/test_bf42_doc.py`)
 * - `data/mdt-docs.json`, `data/ssc-docs.json`, `snippets/*`, `src/scaffold.js`, `docs/knowledge/**`
 *   provenance & anti-BF2 poisoning audit (ported from `tests/test_provenance_audit.py`)
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const docEngine = require("../../src/validator/doc_engine");
const rfaArchive = require("../../src/rfa_archive");
const { splitLinesPython, loadLocalPathsConfig } = require("../../src/validator/reference_data");

function runDocCli(...argv) {
    let out = "";
    let err = "";
    const code = docEngine.runBf42DocCli(argv, {
        stdout: (s) => { out += s; },
        stderr: (s) => { err += s; }
    });
    return { code, out, err };
}

function collectFilesRecursive(rootDir, predicate) {
    const out = [];
    if (!fs.existsSync(rootDir)) return out;
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.isFile() && predicate(full, e.name)) out.push(full);
        }
    };
    walk(rootDir);
    return out.sort();
}

describe("bf42_doc (Pure JS) — Unit & Vanilla Corpus Suite", () => {
    it("resolves exact properties and set-prefix equivalents in doc subcommand", () => {
        const r1 = runDocCli("doc", "setTorque", "--json");
        assert.equal(r1.code, 0);
        const payload = JSON.parse(r1.out);
        assert.ok("objecttemplate.settorque" in payload);
        assert.ok("objecttemplate.torque" in payload);

        const rFull = runDocCli("doc", "ObjectTemplate.setTorque", "--json");
        assert.equal(rFull.code, 0);
        assert.ok("objecttemplate.settorque" in JSON.parse(rFull.out));

        const rBare = runDocCli("doc", "ObjectTemplate.torque", "--json");
        assert.equal(rBare.code, 0);
        assert.ok("objecttemplate.torque" in JSON.parse(rBare.out));

        const rEff = runDocCli("doc", "colorRGBAOverTime");
        assert.equal(rEff.code, 0);
        assert.ok(rEff.out.includes("SpriteParticle"));
        assert.ok(rEff.out.includes("[retail_exe]"));

        const rMiss = runDocCli("doc", "definitely_not_a_real_bf42_prop_xyz");
        assert.equal(rMiss.code, 1);
    });

    it("lists and filters ObjectTemplate and GeometryTemplate type matrices", () => {
        const rList = runDocCli("type", "--list", "--json");
        assert.equal(rList.code, 0);
        const summary = JSON.parse(rList.out);
        assert.equal(summary.objectTemplate.length, 46);
        assert.equal(summary.geometryTemplate.length, 7);
        assert.ok(summary.objectTemplate.includes("ActiveKitPart"));
        assert.ok(summary.geometryTemplate.includes("StandardMesh"));

        const rFilter = runDocCli("type", "Emitter", "--filter", "speed", "--json");
        assert.equal(rFilter.code, 0);
        const filtered = JSON.parse(rFilter.out);
        assert.ok(filtered.count > 0);
        for (const prop of filtered.props) {
            assert.ok(prop.toLowerCase().includes("speed"));
        }

        const rAkp = runDocCli("type", "ActiveKitPart", "--json");
        assert.equal(rAkp.code, 0);
        const akpProps = new Set(JSON.parse(rAkp.out).props.map((p) => p.toLowerCase()));
        for (const expected of ["setactiveacceleration", "settrigger", "overrideairmovementinhibitations"]) {
            assert.ok(akpProps.has(expected), `Missing ${expected}`);
        }

        const rBad = runDocCli("type", "NonExistentTemplateType");
        assert.equal(rBad.code, 1);
    });

    it("matches all 184 constants in reference/constants.txt", () => {
        const constFile = path.join(REPO_ROOT, "reference", "constants.txt");
        assert.ok(fs.existsSync(constFile));
        const expected = new Map();
        for (const raw of splitLinesPython(fs.readFileSync(constFile, "utf8"))) {
            const line = raw.trim();
            if (!line || line.startsWith("#") || line.toLowerCase().startsWith("rem ")) continue;
            const parts = line.split(/\s+/);
            if (parts.length >= 2) expected.set(parts[0].toLowerCase(), parts[1]);
        }
        assert.equal(expected.size, 184);

        const rAll = runDocCli("const", "--list", "--limit", "500", "--json");
        assert.equal(rAll.code, 0);
        const allConsts = JSON.parse(rAll.out);
        const missing = Array.from(expected.keys()).filter((k) => !(k in allConsts));
        assert.deepEqual(missing, []);
        assert.equal(String(allConsts.c_pifire.value), expected.get("c_pifire"));
        assert.equal(String(allConsts.c_nighostalways.value), expected.get("c_nighostalways"));

        const rMiss = runDocCli("const", "c_DefinitelyNotARealConstantXYZ");
        assert.equal(rMiss.code, 1);
    });

    it("applies --type and --class search filters without leaking unrelated properties", () => {
        const r1 = runDocCli("search", "torque", "--type", "Engine", "--json");
        assert.equal(r1.code, 0);
        const payload = JSON.parse(r1.out);
        assert.ok("objecttemplate.settorque" in payload);
        assert.ok("objecttemplate.torque" in payload);
        for (const k of Object.keys(payload)) {
            assert.ok(k.startsWith("objecttemplate."), k);
        }

        const rFl = runDocCli("search", "float", "--type", "FloatingBundle", "--json");
        assert.equal(rFl.code, 0);
        const flPayload = JSON.parse(rFl.out);
        assert.ok("objecttemplate.setfloatmaxlift" in flPayload);
        assert.ok(!("objecttemplate.acceleration" in flPayload));

        const rCls = runDocCli("search", "gravity", "--class", "physics", "--json");
        assert.equal(rCls.code, 0);
        const clsPayload = JSON.parse(rCls.out);
        assert.ok("physics.gravity" in clsPayload);
        for (const entry of Object.values(clsPayload)) {
            assert.equal(String(entry.class || "").toLowerCase(), "physics");
        }

        const rBad = runDocCli("search", "gravity", "--type", "BogusType");
        assert.equal(rBad.code, 1);
    });

    it("checks valid, invalid, deprecated, and BF2 properties accurately", () => {
        const r1 = runDocCli("check", "Engine", "torque", "--json");
        assert.equal(r1.code, 0);
        const res = JSON.parse(r1.out);
        assert.equal(res.valid, true);
        assert.equal(res.matchedForm, "torque");

        for (const propArg of ["setTorque", "ObjectTemplate.setTorque"]) {
            const rEq = runDocCli("check", "Engine", propArg, "--json");
            assert.equal(rEq.code, 0);
            const resEq = JSON.parse(rEq.out);
            assert.equal(resEq.valid, true);
            assert.equal(resEq.matchedForm, "torque");
        }

        const rGeo = runDocCli("check", "StandardMesh", "file", "--json");
        assert.equal(rGeo.code, 0);
        assert.equal(JSON.parse(rGeo.out).valid, true);

        const rInv = runDocCli("check", "FireArms", "startoneffects", "--json");
        assert.equal(rInv.code, 1);
        const resInv = JSON.parse(rInv.out);
        assert.equal(resInv.valid, false);
        assert.ok(resInv.supportedOn.includes("EffectBundle"));

        const rUnk = runDocCli("check", "BogusType", "torque");
        assert.equal(rUnk.code, 2);

        const rBf2Prop = runDocCli("check", "PlayerControlObject", "activeSafe", "--json");
        assert.equal(rBf2Prop.code, 1);
        assert.deepEqual(JSON.parse(rBf2Prop.out).supportedOn, []);

        const rDep = runDocCli("check", "HandFireArms", "setAmomBarPosX", "--json");
        assert.equal(rDep.code, 1);
        const resDep = JSON.parse(rDep.out);
        assert.equal(resDep.valid, false);
        assert.ok(String(resDep.mdtNote || "").includes("SetAmmoBarPosX"));

        assert.equal(runDocCli("type", "GenericFireArm").code, 1);
        assert.equal(runDocCli("const", "c_ETNewCar2").code, 1);
    });

    it("resolves binary-extracted additive retail commands", () => {
        const expectedCmds = [
            ["AI.createSAI", "-> void"],
            ["AI.deactivateBot", "int -> bool"],
            ["weaponTemplate.soundSphereRadius", "[float] -> float"],
            ["objectiveManager.attackerLoseTicketsOnDeath", "[bool] -> bool"],
            ["Object.geometry.applySway", "Vec2 float -> void"],
            ["Object.addItem", "string int -> void"],
            ["Game.showVersion", "-> void"]
        ];
        for (const [fullName, expectedSig] of expectedCmds) {
            const r = runDocCli("doc", fullName, "--json");
            assert.equal(r.code, 0, `Expected ${fullName} to resolve`);
            const payload = JSON.parse(r.out);
            const key = fullName.toLowerCase();
            assert.ok(key in payload);
            assert.equal(payload[key].sig, expectedSig);
            assert.equal(payload[key].engine, true);
            assert.equal(payload[key].source, "bf1942_r");
        }
    });

    it("validates >600 unique vanilla Objects*.rfa (type, property) pairs when local game install is configured", (t) => {
        const paths = loadLocalPathsConfig(REPO_ROOT);
        const gameDir = paths["BF1942-Game-Install"];
        if (!gameDir || !fs.existsSync(gameDir)) {
            t.skip("BF1942-Game-Install not configured in local-paths.json");
            return;
        }
        const archivesDir = path.join(gameDir, "Mods", "bf1942", "Archives");
        if (!fs.existsSync(archivesDir)) {
            t.skip(`Missing ${archivesDir}`);
            return;
        }
        const rfaFiles = rfaArchive.sortRfaPaths(
            fs.readdirSync(archivesDir)
                .filter((n) => n.toLowerCase().startsWith("objects") && n.toLowerCase().endsWith(".rfa"))
                .map((n) => path.join(archivesDir, n))
        );
        if (rfaFiles.length === 0) {
            t.skip("No vanilla objects*.rfa found");
            return;
        }

        const KNOWN_VANILLA_DICE_QUIRKS = new Set([
            "geometrytemplate:skeletoncollisionmesh.file",
            "geometrytemplate:standardmesh.swayenable",
            "geometrytemplate:standardmesh.swayrangedegrees",
            "objecttemplate:bundle.startoneffects",
            "objecttemplate:effectbundle.loddistance",
            "objecttemplate:firearms.startoneffects",
            "objecttemplate:handfirearms.disttomindamage",
            "objecttemplate:handfirearms.disttostartlosedamage",
            "objecttemplate:handfirearms.forceonexplosion",
            "objecttemplate:handfirearms.mindamage",
            "objecttemplate:handfirearms.startoneffects",
            "objecttemplate:projectile.ammotype",
            "objecttemplate:simpleobject.addtemplate",
            "objecttemplate:simpleobject.startoneffects",
            "objecttemplate:bundle.nocollisionsasdestroyed",
            "objecttemplate:handfirearms.setamombarposx",
            "objecttemplate:handfirearms.setamombarposy",
            "objecttemplate:handfirearms.setamombartextposx",
            "objecttemplate:handfirearms.setamombartextposy",
            "objecttemplate:playercontrolobject.canberepaiedasdestroyed",
            "objecttemplate:simpleobject.stalingradhouse",
            "geometrytemplate:animatedmesh.setlodpercent",
            "objecttemplate:bundle.setinputid",
            "objecttemplate:firearms.adddevfire",
            "objecttemplate:floatingbundle.setsinkingspeedmod",
            "objecttemplate:handfirearms.adddevfire",
            "objecttemplate:handfirearms.adddevjump",
            "objecttemplate:handfirearms.adddevpitch",
            "objecttemplate:handfirearms.adddevrun",
            "objecttemplate:handfirearms.adddevstrafe",
            "objecttemplate:handfirearms.adddevwalk",
            "objecttemplate:handfirearms.adddevyaw",
            "objecttemplate:handfirearms.maxdeviation",
            "objecttemplate:handfirearms.mindevcrouching",
            "objecttemplate:handfirearms.mindeviation",
            "objecttemplate:handfirearms.mindevlying",
            "objecttemplate:handfirearms.mindevstanding",
            "objecttemplate:handfirearms.projectilevisible",
            "objecttemplate:handfirearms.setinputid",
            "objecttemplate:handfirearms.subdev",
            "objecttemplate:handfirearms.subdevcrouching",
            "objecttemplate:handfirearms.subdevlying",
            "objecttemplate:handfirearms.subdevstanding",
            "objecttemplate:playercontrolobject.deatheffectname",
            "objecttemplate:playercontrolobject.exittimer",
            "objecttemplate:projectile.hasstarteffect",
            "objecttemplate:projectile.timeonendeffect",
            "objecttemplate:spriteparticle.usemipmap"
        ]);

        const data = docEngine.loadMdtDocs();
        const objMatrix = new Map();
        for (const [k, v] of Object.entries(data.typeMatrices.objectTemplate)) {
            objMatrix.set(k.toLowerCase(), new Set((v.props || []).map((p) => p.toLowerCase())));
        }
        const geoMatrix = new Map();
        for (const [k, v] of Object.entries(data.typeMatrices.geometryTemplate)) {
            geoMatrix.set(k.toLowerCase(), new Set((v.props || []).map((p) => p.toLowerCase())));
        }

        const conTexts = [];
        const objTypes = new Map();
        const geoTypes = new Map();
        const createRe = /^(objecttemplate|geometrytemplate)\.create\s+(\S+)\s+(\S+)/i;
        const activeRe = /^(objecttemplate|geometrytemplate)\.active\s+(\S+)/i;
        const propRe = /^(objecttemplate|geometrytemplate)\.([a-z0-9_]+)\b/i;

        for (const rfaPath of rfaFiles) {
            const entries = rfaArchive.listRfaEntries(rfaPath);
            const conPaths = entries.filter((e) => e.path.toLowerCase().endsWith(".con")).map((e) => e.path);
            const batchTexts = rfaArchive.readRfaFilesBatch(rfaPath, conPaths);
            for (const ep of conPaths) {
                const normKey = rfaArchive.normalizeRfaMember(ep);
                const text = batchTexts[normKey] || "";
                if (!text) continue;
                conTexts.push([`${path.basename(rfaPath)}:${ep}`, text]);
                let inRem = false;
                for (const raw of splitLinesPython(text)) {
                    const line = raw.trim();
                    const low = line.toLowerCase();
                    if (!line || low.startsWith("rem ") || low === "rem") continue;
                    if (low.startsWith("beginrem")) { inRem = true; continue; }
                    if (low.startsWith("endrem")) { inRem = false; continue; }
                    if (inRem) continue;
                    const m = createRe.exec(line);
                    if (m) {
                        const ns = m[1].toLowerCase();
                        const ttype = m[2].toLowerCase();
                        const tname = m[3].toLowerCase();
                        if (ns === "objecttemplate") objTypes.set(tname, ttype);
                        else geoTypes.set(tname, ttype);
                    }
                }
            }
        }

        const checkedPairs = new Set();
        const failures = [];
        for (const [source, text] of conTexts) {
            let curObj = null;
            let curGeo = null;
            let inRem = false;
            for (const raw of splitLinesPython(text)) {
                const line = raw.trim();
                const low = line.toLowerCase();
                if (!line || low.startsWith("rem ") || low === "rem") continue;
                if (low.startsWith("beginrem")) { inRem = true; continue; }
                if (low.startsWith("endrem")) { inRem = false; continue; }
                if (inRem) continue;

                const mCr = createRe.exec(line);
                if (mCr) {
                    if (mCr[1].toLowerCase() === "objecttemplate") curObj = mCr[2].toLowerCase();
                    else curGeo = mCr[2].toLowerCase();
                    continue;
                }
                const mAct = activeRe.exec(line);
                if (mAct) {
                    if (mAct[1].toLowerCase() === "objecttemplate") curObj = objTypes.get(mAct[2].toLowerCase()) || null;
                    else curGeo = geoTypes.get(mAct[2].toLowerCase()) || null;
                    continue;
                }
                const mProp = propRe.exec(line);
                if (!mProp) continue;
                const ns = mProp[1].toLowerCase();
                const prop = mProp[2].toLowerCase();
                const curType = ns === "objecttemplate" ? curObj : curGeo;
                if (!curType) continue;
                const pairKey = `${ns}:${curType}.${prop}`;
                if (KNOWN_VANILLA_DICE_QUIRKS.has(pairKey)) continue;

                const validProps = (ns === "objecttemplate" ? objMatrix : geoMatrix).get(curType);
                if (!validProps) {
                    failures.push(`${ns}:${curType}.<unknown-type> (${source})`);
                    continue;
                }
                checkedPairs.add(pairKey);
                const alt = prop.startsWith("set") ? prop.slice(3) : `set${prop}`;
                if (!validProps.has(prop) && !validProps.has(alt)) {
                    failures.push(`${pairKey} (${source})`);
                }
            }
        }

        assert.ok(checkedPairs.size > 600, `Expected >600 pairs, got ${checkedPairs.size}`);
        assert.deepEqual(failures, []);
    });
});

describe("Command Provenance, Snippets, Knowledge Docs & Anti-Poisoning Audit", () => {
    const VALID_PROVENANCES = new Set(["retail_exe", "debug_exe_only", "unsupported"]);
    const mdtData = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "data", "mdt-docs.json"), "utf8"));
    const props = mdtData.properties;
    const types = mdtData.types;

    function resolveProp(clsName, methodName) {
        const c = clsName.toLowerCase();
        const m = methodName.toLowerCase();
        if (props[`${c}.${m}`]) return props[`${c}.${m}`];
        if ((m.startsWith("set") || m.startsWith("get")) && m.length > 3 && props[`${c}.${m.slice(3)}`]) {
            return props[`${c}.${m.slice(3)}`];
        }
        if (!m.startsWith("set") && props[`${c}.set${m}`]) {
            return props[`${c}.set${m}`];
        }
        return null;
    }

    it("stamps valid 3-tier provenance on every mdt-docs.json property and type", () => {
        const counts = {};
        for (const [k, p] of Object.entries(props)) {
            assert.ok(VALID_PROVENANCES.has(p.provenance), `Invalid provenance on '${k}': ${p.provenance}`);
            counts[p.provenance] = (counts[p.provenance] || 0) + 1;
        }
        assert.deepEqual(counts, mdtData.meta.provenanceCounts);
        for (const [tk, t] of Object.entries(types)) {
            assert.ok(VALID_PROVENANCES.has(t.provenance), `Invalid provenance on type '${tk}': ${t.provenance}`);
        }
    });

    it("preserves retail_exe vs unsupported classification on audited spot checks", () => {
        const mustBeRetail = [
            "game.enablefreecamera",
            "objecttemplate.torque",
            "objecttemplate.setacceleration",
            "shadermanager.settextureparam",
            "ai.saienable",
            "ai.addinterpreterentry",
            "soldiersound.setrunfrequency",
            "materialmanager.setcell",
            "materialmanager.seteffecttemplate",
            "aistrategy.createstrategy",
            "aisettings.createbehaviourmodifiers"
        ];
        for (const key of mustBeRetail) {
            assert.ok(key in props, `Missing retail command: ${key}`);
            assert.equal(props[key].provenance, "retail_exe");
            assert.equal(props[key].engine, true);
        }

        const mustBeUnsupported = [
            "objecttemplate.altweapon",
            "objecttemplate.entryradius",
            "objecttemplate.setamombarposx",
            "objecttemplate.setamombarposy",
            "objecttemplate.canberepaiedasdestroyed",
            "objecttemplate.nocollisionsasdestroyed",
            "ai.setsmoothin",
            "water.basetex",
            "objecttemplate.adddevjump",
            "objecttemplate.setcoronascale",
            "animationstatemachine.setuserrandomstarttime",
            "musicmanager.creategroup"
        ];
        for (const key of mustBeUnsupported) {
            assert.ok(key in props, `Missing legacy unsupported doc: ${key}`);
            assert.equal(props[key].provenance, "unsupported");
        }
    });

    it("verifies 100% of .con snippet commands resolve to retail_exe with zero BF2 poisoning", () => {
        const snippets = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "snippets", "bf1942.code-snippets"), "utf8"));
        const reTabChoice = /\$\{\d+\|([^|}]+)[^}]*\}/g;
        const reTabDefault = /\$\{\d+:([^}]*)\}/g;
        const reTabSimple = /\$\d+|\$\{\d+\}/g;
        const reConCmd = /^\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\.([A-Za-z_][A-Za-z0-9_]*)\b/;

        const stripPlaceholders = (line) => {
            let s = line;
            for (let i = 0; i < 4; i++) {
                const s2 = s
                    .replace(reTabChoice, "$1")
                    .replace(reTabDefault, "$1")
                    .replace(reTabSimple, "placeholder");
                if (s2 === s) break;
                s = s2;
            }
            return s;
        };

        const bad = [];
        let checked = 0;
        for (const [snipName, snip] of Object.entries(snippets)) {
            const body = Array.isArray(snip.body) ? snip.body : splitLinesPython(String(snip.body || ""));
            for (let idx = 0; idx < body.length; idx++) {
                const line = stripPlaceholders(body[idx]).trim();
                const low = line.toLowerCase();
                if (
                    !line ||
                    low.startsWith("rem ") || low.startsWith("rem\t") ||
                    low.startsWith("beginrem") || low.startsWith("endrem") ||
                    low.startsWith("if ") || low.startsWith("elseif ") || low === "else" || low.startsWith("endif") ||
                    low.startsWith("run ") || low.startsWith("include ") ||
                    low.startsWith("var ") || low.startsWith("const ") || low.startsWith("echo ")
                ) {
                    continue;
                }
                const m = reConCmd.exec(line);
                if (!m || m[1].toLowerCase().startsWith("v_")) continue;
                checked++;
                const pdoc = resolveProp(m[1], m[2]);
                if (!pdoc) {
                    bad.push(`${snipName}:${idx + 1} -> ${m[1]}.${m[2]} (NOT FOUND)`);
                } else if (pdoc.provenance !== "retail_exe") {
                    bad.push(`${snipName}:${idx + 1} -> ${m[1]}.${m[2]} (provenance=${pdoc.provenance})`);
                }
            }
        }
        assert.ok(checked > 100);
        assert.deepEqual(bad, []);

        const reBf2Poison = /\b(?:activeSafe|ETNewCar2|newCar2|GenericFireArm|host\.registerHandler|import\s+bf2)\b|\.tweak\b/i;
        for (const p of collectFilesRecursive(path.join(REPO_ROOT, "snippets"), (_f, n) => n.endsWith(".code-snippets"))) {
            const obj = JSON.parse(fs.readFileSync(p, "utf8"));
            for (const [name, snip] of Object.entries(obj)) {
                const txt = Array.isArray(snip.body) ? snip.body.join("\n") : String(snip.body || "");
                assert.equal(reBf2Poison.test(txt), false, `BF2 construct found in snippet '${name}'`);
            }
        }
        const scaffoldTxt = fs.readFileSync(path.join(REPO_ROOT, "src", "scaffold.js"), "utf8");
        assert.equal(reBf2Poison.test(scaffoldTxt), false, "BF2 construct found in src/scaffold.js");
    });

    it("guards cross-link commands and forbids known hallucinated commands across JS validator & extension", () => {
        const expectedCrossLinks = [
            ["aiStrategy", "createConstantCondition"],
            ["aiStrategy", "createHomogenousCondition"],
            ["aiStrategy", "createHeterogeneousCondition"],
            ["aiStrategy", "createAreaCondition"],
            ["aiStrategy", "createPrerequisite"],
            ["aiStrategy", "createStrategy"],
            ["aiStrategy", "addCondition"],
            ["aiStrategy", "setPrerequisite"],
            ["aiStrategy", "setActiveCondition"],
            ["aiStrategy", "setActivePrerequisite"],
            ["aiStrategy", "setActiveStrategy"],
            ["aiStrategy", "addRequiredPrecedingStrategy"],
            ["aiStrategy", "addProhibitedPrecedingStrategy"],
            ["aiStrategy", "forceStrategy"],
            ["aiSettings", "createBehaviourModifiers"],
            ["aiSettings", "setBasicBotWeights"],
            ["aiSettings", "activeBehaviourModifiers"],
            ["ai", "addSAIStrategy"],
            ["MaterialManager", "setEffectTemplate"],
            ["MaterialManager", "setCell"],
            ["Game", "addLevel"],
            ["renderer", "playBink"]
        ];
        for (const [clsName, methName] of expectedCrossLinks) {
            const pdoc = resolveProp(clsName, methName);
            assert.ok(pdoc, `Missing cross-link command: ${clsName}.${methName}`);
            assert.equal(pdoc.provenance, "retail_exe");
        }

        const forbidden = [
            "createTimeCondition",
            "aiStrategy.setStrategy",
            "setUnitWeights",
            "MaterialManager.createEffect",
            "MaterialManager.setSoundTemplate",
            "setBeforeSpawnCameraRotation",
            "customGameFlushArchives"
        ];
        const sourceFiles = [
            path.join(REPO_ROOT, "src", "vfs_integration.js"),
            path.join(REPO_ROOT, "src", "scaffold.js"),
            path.join(REPO_ROOT, "snippets", "bf1942.code-snippets"),
            ...collectFilesRecursive(path.join(REPO_ROOT, "src", "validator"), (_f, n) => n.endsWith(".js"))
        ];
        for (const sp of sourceFiles) {
            const txt = fs.readFileSync(sp, "utf8");
            for (const badTok of forbidden) {
                assert.equal(txt.includes(badTok), false, `Forbidden hallucinated command '${badTok}' in ${path.basename(sp)}`);
            }
        }
    });

    it("verifies all knowledge markdown docs have provenance badges and ssc-docs.json matches 07-sound-and-music.md", () => {
        const knowledgeRoot = path.join(REPO_ROOT, "docs", "knowledge");
        const mdFiles = collectFilesRecursive(knowledgeRoot, (_f, n) => n.endsWith(".md"));
        assert.ok(mdFiles.length >= 40, `Expected >=40 knowledge docs, found ${mdFiles.length}`);
        const reBadge = /\[(?:EXE|DBG|RFA|MDT|INVALID)\]/;
        for (const p of mdFiles) {
            const headLines = splitLinesPython(fs.readFileSync(p, "utf8")).slice(0, 22);
            const provLines = headLines.filter((ln) => ln.includes("**Provenance:**"));
            assert.ok(provLines.length > 0, `Missing Provenance header in ${path.relative(knowledgeRoot, p)}`);
            assert.ok(provLines.some((ln) => reBadge.test(ln)), `Missing badge in ${path.relative(knowledgeRoot, p)}`);
        }

        const ssc = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "data", "ssc-docs.json"), "utf8"));
        const mdText = fs.readFileSync(path.join(knowledgeRoot, "vanilla-bf1942", "07-sound-and-music.md"), "utf8");
        const directives = ssc.directives || {};
        assert.ok(Object.keys(directives).length >= 20);
        for (const [key, entry] of Object.entries(directives)) {
            assert.equal(key, key.toLowerCase());
            assert.ok(VALID_PROVENANCES.has(entry.provenance));
            assert.ok(entry.label && entry.usage && entry.desc);
            if (!entry.hideFromCompletions) {
                assert.ok(mdText.includes(`\`${entry.label}\``), `Missing SSC directive ${entry.label} in 07-sound-and-music.md`);
            }
        }
        for (const eName of ["controlDestination", "controlSource", "envelope", "trigger", "stop", "#templateLevel"]) {
            const grp = ssc.enums[eName];
            assert.ok(grp && Array.isArray(grp.valid) && grp.valid.length > 0);
            for (const v of grp.valid) {
                const vDoc = grp.values[v.toLowerCase()];
                assert.ok(vDoc && VALID_PROVENANCES.has(vDoc.provenance));
            }
        }
    });
});
