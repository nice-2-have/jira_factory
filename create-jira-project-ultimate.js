#!/usr/bin/env node
// create-jira-project-ultimate.js

const https = require('https');
const fs = require('fs');
const path = require('path');

// ========== Config ==========
const EMAIL = process.env.JIRA_EMAIL || 'simon@jventures.co.th';
const TOKEN = (() => {
  if (process.env.JIRA_TOKEN) return process.env.JIRA_TOKEN;
  const tokenFile = path.join(__dirname, 'personal_token.txt');
  if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, 'utf8').trim();
  throw new Error('ไม่พบ JIRA_TOKEN ใน env และไม่มีไฟล์ personal_token.txt');
})();
const BASE_URL = 'jventures.atlassian.net';

const REQUIRED_ROLES = [
  { name: 'Developer', description: 'Developers can work on issues and move from To Do to In Progress and to In Review.' },
  { name: 'Lead',      description: 'Team Lead can approve and move from In Review to Testing.' },
  { name: 'QA',        description: 'QA can move from Testing to Done.' },
  { name: 'Manager',   description: 'Manager can approve and has similar permissions to Lead.' },
  { name: 'PO',        description: 'Product Owner can approve and has similar permissions to Manager.' },
  { name: 'Admin',     description: 'Project Owner has full permissions on the project.' }
];

// ========== HTTP Helper ==========
async function callJira(apiPath, method = 'GET', data = null, version = '3') {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64');
    const options = {
      hostname: BASE_URL,
      path: `/rest/api/${version}${apiPath}`,
      method,
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      }
    };
    console.log(`📡 ${method} /rest/api/${version}${apiPath}`);
    const req = https.request(options, (res) => {
      let responseData = '';
      res.on('data', chunk => responseData += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(responseData)); }
          catch (e) { resolve(responseData); }
        } else {
          console.error(`❌ Error ${res.statusCode}:`, responseData);
          reject({ status: res.statusCode, message: responseData, path: apiPath });
        }
      });
    });
    req.on('error', reject);
    if (data) req.write(JSON.stringify(data));
    req.end();
  });
}

async function getAccountIdFromEmail(email) {
  console.log(`🔍 กำลังหา Account ID จาก email: ${email}...`);
  const users = await callJira(`/user/search?query=${encodeURIComponent(email)}`);
  if (users && users.length > 0) {
    console.log(`   ✅ พบ Account ID: ${users[0].accountId}`);
    return users[0].accountId;
  }
  throw new Error(`ไม่พบ user: ${email}`);
}

// ========== Step 1: Roles ==========
async function ensureRoles() {
  console.log(`\n🔐 กำลังตรวจสอบ Roles ที่จำเป็น...`);
  const existingRoles = await callJira('/role');
  const roleMap = {};
  for (const r of existingRoles) roleMap[r.name] = r.id;
  console.log(`   ✅ มี roles อยู่แล้ว: ${Object.keys(roleMap).join(', ')}`);

  for (const required of REQUIRED_ROLES) {
    if (!roleMap[required.name]) {
      console.log(`   🔨 กำลังสร้าง role: ${required.name}...`);
      try {
        const newRole = await callJira('/role', 'POST', {
          name: required.name,
          description: required.description
        }, '2');
        roleMap[required.name] = newRole.id;
        console.log(`   ✅ สร้าง role ${required.name} (ID: ${newRole.id})`);
      } catch (e) {
        console.log(`   ⚠️ ไม่สามารถสร้าง role ${required.name}: ${e.message || JSON.stringify(e)}`);
      }
    }
  }
  return roleMap;
}

// ========== Step 2: Create Project ==========
async function createKanbanProject(projectName, projectKey, leadEmail) {
  console.log(`\n📁 กำลังสร้าง Kanban Project ${projectName} (${projectKey})...`);
  const leadAccountId = await getAccountIdFromEmail(leadEmail);
  const projectData = {
    key: projectKey.toUpperCase(),
    name: projectName,
    projectTypeKey: 'software',
    leadAccountId,
    assigneeType: 'PROJECT_LEAD',
    projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-agility-kanban'
  };
  try {
    return await callJira('/project', 'POST', projectData);
  } catch (error) {
    if (error.status === 400 && error.message && error.message.includes('template specified does not exist')) {
      console.log(`   ⚠️ Template ไม่มี ลองสร้างแบบไม่มี template`);
      delete projectData.projectTemplateKey;
      return await callJira('/project', 'POST', projectData);
    }
    throw error;
  }
}

// ========== Step 3: Add Admin ==========
async function addUserAsAdmin(projectKey, userEmail) {
  console.log(`\n👑 กำลังเพิ่ม ${userEmail} เป็น Admin...`);
  const accountId = await getAccountIdFromEmail(userEmail);
  const projectRoles = await callJira(`/project/${projectKey}/role`);
  const adminRoleUrl = projectRoles['Administrator'];
  if (!adminRoleUrl) throw new Error('ไม่พบ Role Administrator');
  const roleId = adminRoleUrl.split('/').pop();

  for (const payload of [{ accountId }, { user: [accountId] }, { user: accountId }, [accountId]]) {
    try {
      await callJira(`/project/${projectKey}/role/${roleId}`, 'POST', payload, '2');
      console.log(`   ✅ ${userEmail} ได้รับ Role Administrator แล้ว`);
      return true;
    } catch (e) {}
  }
  console.log(`   ⚠️ ไม่สามารถเพิ่ม user อัตโนมัติ → กรุณาเพิ่มเองที่ Project Settings → People`);
  return false;
}

// ========== Step 4: Custom Field: Original Due Date ==========
async function createOriginalDueDateField() {
  console.log(`\n📝 กำลังสร้าง Custom Field 'Original Due Date'...`);
  const existing = await callJira('/field');
  const found = existing.find(f => f.name === 'Original Due Date');
  if (found) {
    console.log(`   ⏩ มี Custom Field อยู่แล้ว: ${found.name} (${found.id})`);
    return found;
  }
  const newField = await callJira('/field', 'POST', {
    name: 'Original Due Date',
    description: 'Original due date (locked after creation, Admin only to edit)',
    type: 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker',
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:daterange'
  });
  console.log(`   ✅ สร้าง Custom Field: ${newField.name} (${newField.id})`);
  return newField;
}

// ========== Step 5: Make Field Required ==========
async function configureFieldRequired(fieldId) {
  console.log(`\n🔧 กำลังตั้งค่า 'Original Due Date' ให้เป็น Required...`);
  try {
    // หา Default Field Configuration
    const result = await callJira('/fieldconfiguration');
    const configs = result.values || result;
    const defaultConfig = Array.isArray(configs)
      ? (configs.find(c => c.isDefault) || configs[0])
      : null;

    if (!defaultConfig) throw new Error('ไม่พบ Field Configuration');
    console.log(`   📋 ใช้ Field Configuration: "${defaultConfig.name}" (ID: ${defaultConfig.id})`);

    // Set isRequired = true
    await callJira(`/fieldconfiguration/${defaultConfig.id}/fields`, 'PUT', {
      fieldConfigurationItems: [{
        id: fieldId,
        isHidden: false,
        isRequired: true,
        description: 'Original due date (locked after creation, Admin only to edit)'
      }]
    });

    console.log(`   ✅ ตั้งค่า 'Original Due Date' เป็น Required สำเร็จ`);
    console.log(`   ℹ️  (ใช้ Default Field Configuration — มีผลกับทุก project ใน Jira instance)`);
    return defaultConfig.id;
  } catch (e) {
    const msg = e.message || JSON.stringify(e).substring(0, 120);
    console.log(`   ⚠️ ตั้งค่า Required ไม่สำเร็จ: ${msg}`);
    console.log(`   💡 ทำเองที่: Jira Settings → Issues → Field Configurations → Default → "Original Due Date" → Required`);
    return null;
  }
}

// ========== Step 6: Components ==========
async function createComponents(projectKey) {
  console.log(`\n🧩 กำลังสร้าง Components...`);
  const comps = ['Frontend', 'Backend', 'Database', 'DevOps', 'QA'];
  let ok = 0;
  for (const c of comps) {
    try {
      await callJira('/component', 'POST', { name: c, project: projectKey });
      console.log(`   ✅ ${c}`);
      ok++;
    } catch (e) {
      console.log(`   ⚠️ ${c} อาจมีอยู่แล้ว`);
    }
  }
  console.log(`   ✅ Components ${ok}/${comps.length}`);
}

// ========== Step 7: Ensure Statuses (In Review, Testing) ==========
async function ensureStatuses(projectId) {
  console.log(`\n📊 กำลังตรวจสอบ Statuses...`);
  const existing = await callJira('/status');
  const byName = {};
  existing.forEach(s => { byName[s.name] = s; });

  // ตรวจสอบ standard statuses (หา alias ถ้า name ต่างนิดหน่อย)
  for (const name of ['To Do', 'In Progress', 'Done']) {
    if (!byName[name]) {
      const alias = existing.find(s =>
        s.name.toLowerCase().replace(/\s+/g, '') === name.toLowerCase().replace(/\s+/g, '')
      );
      if (alias) {
        byName[name] = alias;
        console.log(`   ⏩ "${name}" → ใช้ "${alias.name}" (ID: ${alias.id})`);
      } else {
        console.log(`   ⚠️ ไม่พบ Status "${name}"`);
      }
    } else {
      console.log(`   ⏩ "${name}" มีอยู่แล้ว (ID: ${byName[name].id})`);
    }
  }

  // สร้าง In Review และ Testing ถ้าไม่มี
  for (const s of [{ name: 'In Review', statusCategory: 'IN_PROGRESS' }, { name: 'Testing', statusCategory: 'IN_PROGRESS' }]) {
    if (byName[s.name]) {
      console.log(`   ⏩ "${s.name}" มีอยู่แล้ว (ID: ${byName[s.name].id})`);
      continue;
    }
    try {
      const result = await callJira('/statuses', 'POST', {
        scope: { type: 'PROJECT', project: { id: String(projectId) } },
        statuses: [{ name: s.name, statusCategory: s.statusCategory, description: '' }]
      });
      const created = Array.isArray(result) ? result[0] : result;
      byName[s.name] = created;
      console.log(`   ✅ สร้าง Status "${s.name}" (ID: ${created.id})`);
    } catch (e) {
      const msg = e.message || JSON.stringify(e).substring(0, 80);
      console.log(`   ⚠️ สร้าง "${s.name}" ไม่ได้: ${msg}`);
      console.log(`   💡 สร้างเองที่: Jira Settings → Issues → Statuses → Add Status`);
    }
  }

  return byName;
}

// ========== Step 8: Workflow with Role-Based Transitions ==========
function buildRoleCondition(roleIds) {
  const ids = roleIds.filter(Boolean).map(String);
  if (ids.length === 0) return null;
  if (ids.length === 1) {
    return {
      nodeType: 'simple',                          // ต้อง lowercase
      type: 'InProjectRoleCondition',
      configuration: { projectRole: { id: ids[0] } }
    };
  }
  return {
    nodeType: 'compound',                          // ต้อง lowercase
    operator: 'OR',
    conditions: ids.map(id => ({
      nodeType: 'simple',
      type: 'InProjectRoleCondition',
      configuration: { projectRole: { id } }
    }))
  };
}

function buildTransition(name, description, fromIds, toId, roleIds) {
  const t = {
    name,
    description,
    from: fromIds.filter(Boolean).map(id => ({ id: String(id) })),
    to: { id: String(toId) },
    type: 'DIRECTED'
  };
  const cond = buildRoleCondition(roleIds);
  if (cond) t.rules = { conditionsTree: cond };
  return t;
}

async function createWorkflowWithTransitions(projectKey, projectId, statusMap, roleMap) {
  console.log(`\n⚙️ กำลังสร้าง Workflow พร้อม Role-Based Transitions...`);

  const sid = name => statusMap[name]?.id || null;
  const todoId      = sid('To Do');
  const inProgId    = sid('In Progress');
  const inReviewId  = sid('In Review');
  const testingId   = sid('Testing');
  const doneId      = sid('Done');

  const missing = [
    !todoId && 'To Do', !inProgId && 'In Progress',
    !inReviewId && 'In Review', !testingId && 'Testing', !doneId && 'Done'
  ].filter(Boolean);

  if (missing.length > 0) {
    console.log(`   ⚠️ ไม่พบ Status IDs: ${missing.join(', ')} — บาง transition อาจไม่ถูกสร้าง`);
  }

  const devLead        = [roleMap['Developer'], roleMap['Lead']];
  const approveRoles   = [roleMap['Lead'], roleMap['Manager'], roleMap['PO'], roleMap['Admin']];
  const rejectRoles    = [roleMap['Lead'], roleMap['Manager']];
  const qaLead         = [roleMap['QA'], roleMap['Lead']];

  // ตาม spec: Transition 1-5 + Reopen (optional)
  const transitionDefs = [
    // T1: To Do → In Progress
    todoId && inProgId   && ['Start Progress',        'Developer/Lead เริ่มงาน',              [todoId],     inProgId,   devLead],
    // T2: In Progress → In Review
    inProgId && inReviewId && ['Submit for Review',   'Developer/Lead ส่ง review',             [inProgId],   inReviewId, devLead],
    // T3: In Review → Testing
    inReviewId && testingId && ['Approve for Testing','Lead/Manager/PO/Admin อนุมัติ',          [inReviewId], testingId,  approveRoles],
    // T4: In Review → In Progress (Reject)
    inReviewId && inProgId  && ['Reject to In Progress','Lead/Manager Reject กลับไปแก้',       [inReviewId], inProgId,   rejectRoles],
    // T5: Testing → Done
    testingId && doneId  && ['Mark as Done',           'QA/Lead ปิดงาน',                       [testingId],  doneId,     qaLead],
    // Reopen: Done → In Progress
    doneId && inProgId   && ['Reopen',                 'Lead/Manager/PO/Admin เปิดงานใหม่',    [doneId],     inProgId,   approveRoles]
  ].filter(Boolean);

  const transitions = transitionDefs.map(([name, desc, from, to, roles]) =>
    buildTransition(name, desc, from, to, roles)
  );

  // *** Initial transition (บังคับ) — Jira ไม่ยอมรับ workflow ที่ไม่มี initial transition ***
  if (todoId) {
    transitions.unshift({
      name: 'Create',
      description: 'Issue ถูกสร้าง',
      from: [],
      to: { id: String(todoId) },
      type: 'initial'
    });
  }

  const workflowStatuses = [...new Set([todoId, inProgId, inReviewId, testingId, doneId].filter(Boolean))]
    .map(id => ({ id: String(id) }));

  const workflowName = `Dev Workflow ${projectKey}`;
  const workflowPayload = {
    name: workflowName,
    description: `Role-based development workflow for ${projectKey}`,
    statuses: workflowStatuses,
    transitions
  };

  // ลองสร้าง workflow: ใช้ endpoint ใหม่ก่อน (เก่าถูก remove Feb 2026) แล้ว fallback endpoint เก่า
  let workflow = null;
  const attempts = [
    { label: 'bulk (v3)', fn: () => callJira('/workflows/create', 'POST', { workflows: [workflowPayload] }) },
    { label: 'legacy (v3)', fn: () => callJira('/workflow', 'POST', workflowPayload) },
    { label: 'legacy (v2)', fn: () => callJira('/workflow', 'POST', workflowPayload, '2') }
  ];

  for (const { label, fn } of attempts) {
    try {
      const result = await fn();
      workflow = result?.workflows?.[0] || result;
      console.log(`   ✅ สร้าง Workflow สำเร็จ [${label}]: "${workflowName}"`);
      console.log(`   📋 Transitions: ${transitions.map(t => t.name).join(', ')}`);
      break;
    } catch (e) {
      const errBody = typeof e.message === 'string' ? e.message : JSON.stringify(e);
      console.log(`   ⚠️ [${label}] ล้มเหลว (HTTP ${e.status || '?'}): ${errBody.substring(0, 200)}`);
    }
  }

  if (workflow) {
    await linkWorkflowScheme(projectKey, projectId, workflowName);
  } else {
    console.log(`   ❌ ไม่สามารถสร้าง Workflow ได้ทุก endpoint`);
    console.log(`   💡 กรุณาสร้าง Workflow ด้วยตนเองตาม Transition Matrix ด้านล่าง`);
  }
  return workflow;
}

async function linkWorkflowScheme(projectKey, projectId, workflowName) {
  try {
    const scheme = await callJira('/workflowscheme', 'POST', {
      name: `Workflow Scheme ${projectKey}`,
      description: `Scheme for ${projectKey}`,
      defaultWorkflow: workflowName
    }, '2');
    console.log(`   ✅ สร้าง Workflow Scheme: ${scheme.id}`);

    // ลองผูก scheme กับ project หลายวิธี
    for (const fn of [
      () => callJira(`/workflowscheme/${scheme.id}/project`, 'POST', { projectId: String(projectId) }, '2'),
      () => callJira('/workflowscheme/project', 'PUT', { workflowScheme: { id: scheme.id }, projectId: String(projectId) }, '2')
    ]) {
      try {
        await fn();
        console.log(`   ✅ ผูก Workflow Scheme กับ project สำเร็จ`);
        return scheme;
      } catch (e) {}
    }
    console.log(`   ⚠️ ผูก Workflow Scheme อัตโนมัติไม่ได้`);
    console.log(`   💡 Project Settings → Workflows → Switch scheme → "Workflow Scheme ${projectKey}"`);
    return scheme;
  } catch (e) {
    console.log(`   ⚠️ สร้าง Workflow Scheme ไม่สำเร็จ: ${JSON.stringify(e).substring(0, 100)}`);
    return null;
  }
}

// ========== Step 9: Check duplicate ==========
async function checkProjectExists(projectKey) {
  try {
    await callJira(`/project/${projectKey}`);
    return true;
  } catch (e) {
    return false;
  }
}

// ========== Step 10: Field Recommendations ==========
function printFieldRecommendations(roleMap) {
  console.log(`
📋 ═══════════════════════════════════════════════════════════
   FIELD RECOMMENDATIONS (Item 7)
   ═══════════════════════════════════════════════════════════

   Fields ที่แนะนำให้เปิดใช้ที่ Project Settings → Fields:
   ┌──────────────────┬───────────┬────────────────────────────┐
   │ Field            │ ประเภท    │ หมายเหตุ                   │
   ├──────────────────┼───────────┼────────────────────────────┤
   │ Story Points     │ built-in  │ สำหรับ Estimation          │
   │ Sprint           │ built-in  │ ใช้ถ้าทำ Scrum             │
   │ Epic Link        │ built-in  │ เชื่อม Issue เข้า Epic     │
   │ Priority         │ built-in  │ มีอยู่แล้วในทุก project    │
   │ Labels           │ built-in  │ Categorize issues           │
   │ Fix Version      │ built-in  │ Release planning            │
   │ Component        │ built-in  │ สร้างแล้วในขั้นตอนที่ผ่านมา│
   └──────────────────┴───────────┴────────────────────────────┘

🔒 Original Due Date — Read-Only + Auto-Set (ต้องใช้ Jira Automation):

   Rule 1: Copy Due Date → Original Due Date เมื่อสร้าง Issue
   ─────────────────────────────────────────────────────────
   Trigger : Issue created
   Action  : Edit issue fields
             Original Due Date = {{issue.duedate}}

   Rule 2: ป้องกันแก้ไข Original Due Date (ยกเว้น Admin)
   ─────────────────────────────────────────────────────────
   Trigger   : Issue updated
   Condition : Field changed = "Original Due Date"
   Condition : Current user NOT in role "Admin"
   Action    : Edit issue fields
               Original Due Date = {{issue.changelog.from}} (ย้อนค่าเดิม)

   ตั้งค่า Automation ที่: Project Settings → Automation → Create Rule
`);

  if (roleMap) {
    console.log(`📌 Role IDs สำหรับตั้งค่า Workflow Conditions ด้วยตนเอง:`);
    for (const [name, id] of Object.entries(roleMap)) {
      if (id) console.log(`   ${name.padEnd(12)}: ${id}`);
    }
    console.log('');
  }

  console.log(`⚙️  Workflow Transition Matrix (ถ้าต้องตั้งค่าเอง):
   ┌───┬──────────────────────────────┬──────────────────────────────┐
   │ # │ Transition                   │ Roles ที่ทำได้               │
   ├───┼──────────────────────────────┼──────────────────────────────┤
   │ 1 │ To Do → In Progress          │ Developer, Lead              │
   │ 2 │ In Progress → In Review      │ Developer, Lead              │
   │ 3 │ In Review → Testing          │ Lead, Manager, PO, Admin     │
   │ 4 │ In Review → In Progress      │ Lead, Manager (Reject)       │
   │ 5 │ Testing → Done               │ QA, Lead                     │
   │ 6 │ Done → In Progress (Reopen)  │ Lead, Manager, PO, Admin     │
   └───┴──────────────────────────────┴──────────────────────────────┘
`);
}

// ========== Main ==========
async function main() {
  const projectName = process.argv[2];
  const projectKey  = process.argv[3] || (projectName ? projectName.substring(0, 5).toUpperCase() : null);
  const leadEmail   = process.argv[4] || EMAIL;

  if (!projectName) {
    console.log(`\n🚀 ใช้: node create-jira-project-ultimate.js "<ชื่อโปรเจค>" [KEY] [email]\n`);
    process.exit(1);
  }

  if (await checkProjectExists(projectKey)) {
    console.error(`\n❌ โปรเจค ${projectKey} มีอยู่แล้ว!`);
    process.exit(1);
  }

  console.log(`\n🚀 กำลังสร้างโปรเจค "${projectName}" (${projectKey})`);
  console.log(`👤 Lead: ${leadEmail}\n`);

  // Step 1: Roles
  const roleMap = await ensureRoles();

  // Step 2: Create Project
  const project = await createKanbanProject(projectName, projectKey, leadEmail);

  // Step 3: Add Admin
  await addUserAsAdmin(project.key, leadEmail);

  // Step 4: Custom Field
  const field = await createOriginalDueDateField();

  // Step 5: Make field Required
  await configureFieldRequired(field.id);

  // Step 6: Components
  await createComponents(project.key);

  // Step 7: Statuses (In Review, Testing)
  const statusMap = await ensureStatuses(project.id);

  // Step 8: Workflow + Role-based Transitions
  await createWorkflowWithTransitions(project.key, project.id, statusMap, roleMap);

  // Step 9: Field recommendations + instructions
  printFieldRecommendations(roleMap);

  console.log(`
🎉 ══════════════════════════════════════════════════════════
   สร้างโปรเจคสำเร็จ!
   ══════════════════════════════════════════════════════════
   📁 Project  : https://jventures.atlassian.net/projects/${project.key}
   📝 Field    : ${field.name} (${field.id})
   🧩 Components: Frontend, Backend, Database, DevOps, QA
   🔐 Roles    : ${REQUIRED_ROLES.map(r => r.name).join(', ')}

   📌 TODO หลังจากนี้ (ต้องทำเองที่ Jira UI):
   1. Assign users เข้า roles → Project Settings → People
   2. ถ้า Workflow ไม่ได้ผูกอัตโนมัติ → Project Settings → Workflows → Switch scheme
   3. ตั้งค่า Jira Automation สำหรับ Original Due Date (ดูคำแนะนำข้างบน)
`);
}

main().catch(e => {
  console.error('\n💥 เกิดข้อผิดพลาด:', e.message || JSON.stringify(e));
  process.exit(1);
});
