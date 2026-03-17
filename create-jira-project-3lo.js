#!/usr/bin/env node
// create-jira-project-ultimate.js - Full Version พร้อม Kanban Template + Admin

const https = require('https');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

// ========== Config ==========
const EMAIL = 'simon@jventures.co.th';
const TOKEN = 'ATATT3xFfGF0wPlASUP7Snji1pm2XLnAeXJoAx4aR_hkvsZ2RUT6EwF-qgLcsG_pfjD4k-gmXBijWmjNxghKnfKrHpT4miaRmt7Ae0NXBvP2EucklFlcrqRD9VXkD6i2_65r1j5Qrp_kvcHbXUqZzbIFIRPkMSLzwXyBoUc5OmotLVrWte361DM=0C219BCF'// ใส่ Personal Access Token
const BASE_URL = 'jventures.atlassian.net';

// ========== Helper: Jira API Call ==========
async function callJira(path, method = 'GET', data = null) {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64');
    
    const options = {
      hostname: BASE_URL,
      path: `/rest/api/3${path}`,
      method: method,
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      }
    };

    console.log(`📡 ${method} ${path}`);

    const req = https.request(options, (res) => {
      let responseData = '';
      res.on('data', (chunk) => responseData += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(responseData));
          } catch (e) {
            resolve(responseData);
          }
        } else {
          console.error(`❌ Error ${res.statusCode}:`, responseData);
          reject({
            status: res.statusCode,
            message: responseData,
            path: path
          });
        }
      });
    });

    req.on('error', reject);
    if (data) req.write(JSON.stringify(data));
    req.end();
  });
}

// ========== 1. สร้าง Project (Kanban Template) ==========
async function createProject(projectName, projectKey, leadEmail) {
  console.log(`\n📁 กำลังสร้างโปรเจค ${projectName} (${projectKey})...`);
  
  // หา Account ID จาก email
  const users = await callJira(`/user/search?query=${encodeURIComponent(leadEmail)}`);
  if (!users || users.length === 0) {
    throw new Error(`ไม่พบ user: ${leadEmail}`);
  }
  const leadAccountId = users[0].accountId;
  console.log(`👤 Lead Account ID: ${leadAccountId}`);
  
  // ใช้ Kanban Template จริง
  const projectData = {
    key: projectKey.toUpperCase(),
    name: projectName,
    projectTypeKey: 'software',
    leadAccountId: leadAccountId,
    assigneeType: 'PROJECT_LEAD',
    projectTemplateKey: 'com.atlassian.jira-software-project-templates:jira-software-kanban'
  };

  return await callJira('/project', 'POST', projectData);
}

// ========== 2. เพิ่ม User เป็น Admin ==========
async function addUserAsAdmin(projectKey, userEmail) {
  console.log(`\n👑 กำลังเพิ่ม ${userEmail} เป็น Admin...`);
  
  try {
    // 1. หา Account ID
    const users = await callJira(`/user/search?query=${encodeURIComponent(userEmail)}`);
    if (!users || users.length === 0) {
      throw new Error(`ไม่พบ user: ${userEmail}`);
    }
    const accountId = users[0].accountId;
    
    // 2. หา Role ID ของ Administrators
    const roles = await callJira(`/project/${projectKey}/role`);
    const adminRoleUrl = roles['Administrators'];
    if (!adminRoleUrl) {
      throw new Error('ไม่พบ Role Administrators');
    }
    const roleId = adminRoleUrl.split('/').pop();
    
    // 3. เพิ่ม user เข้า role
    await callJira(`/project/${projectKey}/role/${roleId}`, 'POST', {
      accountId: accountId
    });
    
    console.log(`   ✅ ${userEmail} ได้รับ Role Administrators แล้ว`);
    return true;
  } catch (error) {
    console.log(`   ⚠️ ไม่สามารถเพิ่ม user: ${error.message}`);
    return false;
  }
}

// ========== 3. สร้าง Custom Field ==========
async function createOriginalDueDateField() {
  console.log(`\n📝 กำลังสร้าง Custom Field 'Original Due Date'...`);
  
  try {
    const existingFields = await callJira('/field');
    const existing = existingFields.find(f => f.name === 'Original Due Date');
    
    if (existing) {
      console.log(`   ⏩ มี Custom Field อยู่แล้ว: ${existing.name} (${existing.id})`);
      return existing;
    }
  } catch (e) {}
  
  const fieldData = {
    name: 'Original Due Date',
    description: 'Original due date (locked after creation)',
    type: 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker',
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:daterange'
  };

  return await callJira('/field', 'POST', fieldData);
}

// ========== 4. สร้าง Components ==========
async function createComponents(projectKey) {
  console.log(`\n🧩 กำลังสร้าง Components...`);
  
  const components = ['Frontend', 'Backend', 'Database', 'DevOps', 'QA'];
  let successCount = 0;
  
  for (const comp of components) {
    try {
      await callJira('/component', 'POST', {
        name: comp,
        project: projectKey
      });
      console.log(`   ✅ ${comp}`);
      successCount++;
    } catch (error) {
      console.log(`   ⚠️ ${comp} อาจมีอยู่แล้ว`);
    }
  }
  
  console.log(`   ✅ สร้าง Components ครบ ${successCount}/${components.length}`);
}

// ========== 5. ตรวจสอบว่าโปรเจคซ้ำ ==========
async function checkProjectExists(projectKey) {
  try {
    await callJira(`/project/${projectKey}`);
    return true;
  } catch (error) {
    return false;
  }
}

// ========== Main ==========
async function main() {
  const projectName = process.argv[2];
  const projectKey = process.argv[3] || (projectName ? projectName.substring(0, 5).toUpperCase() : null);
  const leadEmail = process.argv[4] || EMAIL;

  if (!projectName) {
    console.log(`
🚀 Ultimate Jira Project Creator (Kanban)
================================================
วิธีใช้: node create-jira-project-ultimate.js "<ชื่อโปรเจค>" [KEY] [email]

ตัวอย่าง:
  node create-jira-project-ultimate.js "Mobile App" MOBILE simon@jventures.co.th
  node create-jira-project-ultimate.js "Payment System" PAY simon@jventures.co.th
    `);
    process.exit(1);
  }

  try {
    // ตรวจสอบโปรเจคซ้ำ
    const exists = await checkProjectExists(projectKey);
    if (exists) {
      console.error(`\n❌ โปรเจค ${projectKey} มีอยู่แล้ว!`);
      console.error(`   กรุณาใช้ชื่ออื่น`);
      process.exit(1);
    }

    console.log(`
🚀 กำลังสร้างโปรเจค ${projectName} (${projectKey}) แบบ Kanban
========================================
    `);

    // 1. สร้าง Project (Kanban Template)
    const project = await createProject(projectName, projectKey, leadEmail);
    console.log(`✅ สร้างโปรเจค: ${project.name || projectKey} (${project.key}) ID: ${project.id}`);

    // 2. เพิ่ม User เป็น Admin (ทันที)
    await addUserAsAdmin(project.key, leadEmail);

    // 3. สร้าง Custom Field
    const field = await createOriginalDueDateField();
    console.log(`✅ Custom Field: ${field.name} (${field.id || field.key})`);

    // 4. สร้าง Components
    await createComponents(project.key);

    console.log(`
🎉 สร้างโปรเจค Kanban สำเร็จ!
========================================
📁 โปรเจค: ${project.name || projectKey} (${project.key})
🔗 URL: https://jventures.atlassian.net/projects/${project.key}
👤 Lead/Admin: ${leadEmail}
📝 Custom Field: Original Due Date (${field.id || field.key})
🧩 Components: Frontend, Backend, Database, DevOps, QA

📋 ขั้นตอนถัดไป:
   1. ✅ ${leadEmail} เป็น Admin แล้ว (เข้าถึงได้ทันที)
   2. ไปที่ Project Settings → Workflows เพื่อตั้งค่า transitions
   3. ไปที่ Project Settings → People เพื่อเพิ่ม roles อื่นๆ (developer, lead, qa)
   4. ไปที่ Project Settings → Fields เพื่อตั้งค่า Original Due Date
    `);

  } catch (error) {
    console.error('\n❌ Error:', error);
    if (error.status === 400) {
      console.error(`\n💡 คำแนะนำ:`);
      console.error(`   - เปลี่ยนชื่อโปรเจค (ชื่อซ้ำ)`);
      console.error(`   - ใช้ Project Key อื่น`);
      console.error(`   - ตรวจสอบว่า Lead Email ถูกต้อง`);
    }
  }
}

main();
