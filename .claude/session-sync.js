#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

class SessionSync {
    constructor(projectPath = process.cwd()) {
        this.projectPath = projectPath;
        this.sessionDir = path.join(projectPath, '.claude/sessions');
        this.globalSessionDir = path.join(os.homedir(), '.claude/sessions');
        this.currentSessionFile = path.join(projectPath, '.claude/current-session.json');
        
        this.ensureDirs();
    }

    ensureDirs() {
        [this.sessionDir, this.globalSessionDir].forEach(dir => {
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
        });
    }

    generateSessionId() {
        return "session-" + Date.now() + "-" + crypto.randomBytes(4).toString('hex');
    }

    getMachineId() {
        const network = os.networkInterfaces();
        const mac = Object.values(network)
            .flat()
            .find(iface => !iface.internal && iface.mac !== '00:00:00:00:00:00')
            ?.mac || 'unknown';
        
        return crypto.createHash('sha256')
            .update(mac + os.hostname() + os.homedir())
            .digest('hex')
            .substring(0, 12);
    }

    createSavePoint(name, metadata = {}) {
        const sessionId = this.getCurrentSessionId() || this.generateSessionId();
        const machineId = this.getMachineId();
        const timestamp = Date.now();
        
        let commitHash = null;
        let branch = 'unknown';
        try {
            commitHash = require('child_process')
                .execSync('git rev-parse HEAD').toString().trim();
            branch = require('child_process')
                .execSync('git branch --show-current').toString().trim();
        } catch (e) {}
        
        const savePoint = {
            id: "sp-" + timestamp + "-" + crypto.randomBytes(4).toString('hex'),
            sessionId: sessionId,
            name: name,
            timestamp: timestamp,
            machineId: machineId,
            machineName: os.hostname(),
            commitHash: commitHash,
            branch: branch,
            metadata: metadata
        };
        
        const saveFile = path.join(this.sessionDir, savePoint.id + ".json");
        fs.writeFileSync(saveFile, JSON.stringify(savePoint, null, 2));
        
        const globalFile = path.join(this.globalSessionDir, savePoint.id + ".json");
        fs.writeFileSync(globalFile, JSON.stringify(savePoint, null, 2));
        
        this.updateCurrentSession(sessionId, savePoint);
        
        console.log("\n💾 Save Point Created: " + savePoint.id);
        console.log("   📍 Session: " + sessionId);
        console.log("   💻 Machine: " + savePoint.machineName);
        console.log("   🌿 Branch: " + savePoint.branch);
        console.log("   📝 Name: " + name + "\n");
        
        return savePoint;
    }

    loadSavePoint(savePointId) {
        let saveFile = path.join(this.sessionDir, savePointId + ".json");
        
        if (!fs.existsSync(saveFile)) {
            saveFile = path.join(this.globalSessionDir, savePointId + ".json");
        }
        
        if (!fs.existsSync(saveFile)) {
            throw new Error("ไม่พบ save point: " + savePointId);
        }
        
        const savePoint = JSON.parse(fs.readFileSync(saveFile, 'utf8'));
        
        console.log("\n📂 Loading Save Point: " + savePoint.id);
        console.log("   📍 Session: " + savePoint.sessionId);
        console.log("   💻 Original Machine: " + savePoint.machineName);
        console.log("   Current Machine: " + os.hostname());
        console.log("   🌿 Branch: " + savePoint.branch);
        console.log("   📝 Name: " + savePoint.name + "\n");
        
        this.updateCurrentSession(savePoint.sessionId, savePoint);
        
        return savePoint;
    }

    getCurrentSessionId() {
        if (fs.existsSync(this.currentSessionFile)) {
            const current = JSON.parse(fs.readFileSync(this.currentSessionFile, 'utf8'));
            return current.sessionId;
        }
        return null;
    }

    updateCurrentSession(sessionId, lastSavePoint = null) {
        const current = {
            sessionId: sessionId,
            lastAccess: Date.now(),
            lastSavePoint: lastSavePoint?.id,
            machineId: this.getMachineId(),
            machineName: os.hostname()
        };
        
        fs.writeFileSync(this.currentSessionFile, JSON.stringify(current, null, 2));
    }

    listSavePoints(limit = 10) {
        if (!fs.existsSync(this.sessionDir)) return [];
        
        const files = fs.readdirSync(this.sessionDir)
            .filter(f => f.startsWith('sp-') && f.endsWith('.json'))
            .sort()
            .reverse()
            .slice(0, limit);
        
        console.log("\n📋 Save Points (" + files.length + " ล่าสุด):\n");
        
        files.forEach((f, i) => {
            const sp = JSON.parse(fs.readFileSync(path.join(this.sessionDir, f), 'utf8'));
            console.log("   " + (i+1) + ". " + sp.id);
            console.log("      📍 " + sp.name + " (" + new Date(sp.timestamp).toLocaleString('th-TH') + ")");
            console.log("      💻 " + sp.machineName + " | 🌿 " + sp.branch + "\n");
        });
        
        return files;
    }
}

if (require.main === module) {
    const sync = new SessionSync();
    
    const cmd = process.argv[2];
    
    switch(cmd) {
        case 'save':
            sync.createSavePoint(process.argv.slice(3).join(' ') || 'manual save');
            break;
        case 'load':
            const savePointId = process.argv[3];
            if (!savePointId) {
                console.log('❌ ระบุ save point id');
                process.exit(1);
            }
            sync.loadSavePoint(savePointId);
            break;
        case 'list':
            sync.listSavePoints(parseInt(process.argv[3]) || 10);
            break;
        case 'current':
            const currentId = sync.getCurrentSessionId();
            if (currentId) {
                console.log("📍 Current Session: " + currentId);
            } else {
                console.log('❌ ไม่มี session ปัจจุบัน');
            }
            break;
        default:
            console.log("\nคำสั่ง Session Sync:");
            console.log("   session-sync.js save [name]   - สร้าง save point");
            console.log("   session-sync.js load <id>      - โหลด save point");
            console.log("   session-sync.js list [n]       - ดู n save point ล่าสุด");
            console.log("   session-sync.js current         - ดู session ปัจจุบัน\n");
    }
}

module.exports = SessionSync;
