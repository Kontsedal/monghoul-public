import { faker } from '@faker-js/faker';
import type { MongoClient, ObjectId } from 'mongodb';
import { between, now, objectId, pastDate, pick, pickN, recentDate, withIds } from './random';

/** 2. company_hr — HR / employee data */

export async function seedCompanyHR(client: MongoClient) {
  const db = client.db('company_hr');
  console.log('\n👥 Seeding company_hr...');

  const departments = [
    'Engineering',
    'Product',
    'Design',
    'Marketing',
    'Sales',
    'Customer Support',
    'Finance',
    'Legal',
    'HR',
    'Operations'
  ];
  const offices = [
    { city: 'San Francisco', country: 'US', timezone: 'America/Los_Angeles' },
    { city: 'New York', country: 'US', timezone: 'America/New_York' },
    { city: 'London', country: 'GB', timezone: 'Europe/London' },
    { city: 'Berlin', country: 'DE', timezone: 'Europe/Berlin' },
    { city: 'Tokyo', country: 'JP', timezone: 'Asia/Tokyo' },
    { city: 'Remote', country: null, timezone: null }
  ];
  const levels = ['Junior', 'Mid', 'Senior', 'Staff', 'Principal', 'Director', 'VP'];
  const employmentTypes = ['full-time', 'part-time', 'contract', 'intern'];

  const employees = Array.from({ length: 300 }, (_, i) => {
    const firstName = faker.person.firstName();
    const lastName = faker.person.lastName();
    const dept = pick(departments);
    const office = pick(offices);
    const hireDate = pastDate(5);
    const isActive = Math.random() > 0.08;
    return {
      _id: objectId(),
      employeeId: `EMP-${String(1000 + i).padStart(5, '0')}`,
      firstName,
      lastName,
      email: `${firstName.toLowerCase()}.${lastName.toLowerCase()}@example.com`,
      department: dept,
      level: pick(levels),
      title: faker.person.jobTitle(),
      office,
      employmentType: pick(employmentTypes),
      salary: {
        base: between(45000, 250000),
        currency:
          office.country === 'GB'
            ? 'GBP'
            : office.country === 'JP'
              ? 'JPY'
              : office.country === 'DE'
                ? 'EUR'
                : 'USD',
        bonus: Math.random() > 0.4 ? between(2000, 50000) : 0
      },
      skills: pickN(
        [
          'JavaScript',
          'TypeScript',
          'Python',
          'Go',
          'Rust',
          'Java',
          'SQL',
          'MongoDB',
          'PostgreSQL',
          'Redis',
          'React',
          'Vue',
          'Angular',
          'Node.js',
          'Docker',
          'Kubernetes',
          'AWS',
          'GCP',
          'Azure',
          'Terraform',
          'Figma',
          'Sketch',
          'Photoshop',
          'After Effects',
          'Salesforce',
          'HubSpot',
          'Excel',
          'Tableau'
        ],
        between(2, 8)
      ),
      isActive,
      hireDate,
      terminationDate: !isActive ? faker.date.between({ from: hireDate, to: now() }) : null,
      manager: null as ObjectId | null, // filled below
      performanceScore: Math.random() > 0.1 ? Math.round((Math.random() * 3 + 2) * 10) / 10 : null,
      updatedAt: recentDate()
    };
  });
  // Wire up some managers
  const managers = employees.filter((e) =>
    ['Staff', 'Principal', 'Director', 'VP'].includes(e.level)
  );
  for (const emp of employees) {
    if (!['Director', 'VP'].includes(emp.level) && managers.length > 0) {
      const mgr = pick(managers.filter((m) => m.department === emp.department)) || pick(managers);
      if (mgr._id !== emp._id) emp.manager = mgr._id;
    }
  }
  await db.collection('employees').insertMany(withIds(employees));
  await db.collection('employees').createIndex({ employeeId: 1 }, { unique: true });
  await db.collection('employees').createIndex({ email: 1 }, { unique: true });
  await db.collection('employees').createIndex({ department: 1, level: 1 });
  await db.collection('employees').createIndex({ 'office.city': 1 });
  await db.collection('employees').createIndex({ 'salary.base': -1 });
  await db.collection('employees').createIndex({ skills: 1 });
  await db.collection('employees').createIndex({ manager: 1 });
  await db.collection('employees').createIndex({ hireDate: -1 });
  await db
    .collection('employees')
    .createIndex(
      { isActive: 1, terminationDate: 1 },
      { partialFilterExpression: { isActive: false }, name: 'terminated_employees_idx' }
    );

  const attendanceRecords = [];
  const activeEmps = employees.filter((e) => e.isActive);
  for (let dayOffset = 0; dayOffset < 60; dayOffset++) {
    const date = now();
    date.setDate(date.getDate() - dayOffset);
    date.setHours(0, 0, 0, 0);
    if (date.getDay() === 0 || date.getDay() === 6) continue; // skip weekends

    for (const emp of pickN(activeEmps, between(180, 250))) {
      const clockIn = new Date(date);
      clockIn.setHours(between(7, 10), between(0, 59));
      const clockOut = new Date(clockIn);
      clockOut.setHours(clockIn.getHours() + between(7, 10), between(0, 59));
      attendanceRecords.push({
        employeeId: emp._id,
        date,
        clockIn,
        clockOut,
        hoursWorked: Math.round(((clockOut.getTime() - clockIn.getTime()) / 3_600_000) * 100) / 100,
        status: pick(['present', 'present', 'present', 'present', 'late', 'half-day', 'remote']),
        notes: Math.random() > 0.95 ? faker.lorem.sentence() : null
      });
    }
  }
  // Insert in batches to avoid large payload
  for (let i = 0; i < attendanceRecords.length; i += 2000) {
    await db.collection('attendance').insertMany(withIds(attendanceRecords.slice(i, i + 2000)));
  }
  await db.collection('attendance').createIndex({ employeeId: 1, date: -1 });
  await db.collection('attendance').createIndex({ date: -1 });
  await db.collection('attendance').createIndex({ status: 1 });

  const projectStatuses = ['planning', 'active', 'on-hold', 'completed', 'cancelled'] as const;
  const projects = Array.from({ length: 40 }, () => {
    const start = pastDate(1.5);
    const status = pick([...projectStatuses]);
    return {
      _id: objectId(),
      name: `${faker.hacker.verb()} ${faker.hacker.noun()}`.replace(/^./, (c) => c.toUpperCase()),
      code: faker.string.alphanumeric({ length: 6, casing: 'upper' }),
      department: pick(departments),
      status,
      priority: pick(['low', 'medium', 'high', 'critical']),
      budget: between(10000, 500000),
      spent: between(0, 300000),
      lead: pick(managers)?._id ?? null,
      members: pickN(employees, between(3, 15)).map((e) => e._id),
      milestones: Array.from({ length: between(2, 6) }, (_, j) => ({
        name: `Milestone ${j + 1}`,
        dueDate: new Date(start.getTime() + j * 30 * 86_400_000),
        completed: Math.random() > 0.4
      })),
      tags: pickN(
        ['frontend', 'backend', 'infra', 'mobile', 'data', 'security', 'ux', 'devops'],
        between(1, 4)
      ),
      startDate: start,
      endDate: status === 'completed' ? recentDate() : null,
      createdAt: start,
      updatedAt: recentDate()
    };
  });
  await db.collection('projects').insertMany(withIds(projects));
  await db.collection('projects').createIndex({ code: 1 }, { unique: true });
  await db.collection('projects').createIndex({ department: 1, status: 1 });
  await db.collection('projects').createIndex({ lead: 1 });
  await db.collection('projects').createIndex({ members: 1 });
  await db.collection('projects').createIndex({ tags: 1 });

  console.log(
    `  employees: ${employees.length}, attendance: ${attendanceRecords.length}, ` +
      `projects: ${projects.length}`
  );
}
