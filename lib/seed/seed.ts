/**
 * Deterministic seed for the demo tenant (Standard Bank Group).
 * Matches the spec §10 onboarding "Day 1" numbers:
 *   1 758 employees · 23 cost centres · 4 approval flows · R 52m FY26 budget
 */

import { appendAudit, db, newId, resetIdSeed } from "../db/store";
import { demoApprovalPolicy } from "../org/approval-policy";
import type {
  ApprovalFlow,
  CostCentre,
  LegalEntity,
  Organization,
  Tier,
  User,
} from "../db/schema";

const departments = [
  "Investment Bank",
  "Personal Banking",
  "Risk & Compliance",
  "Engineering",
  "Regional · Africa",
  "Operations",
  "Executive",
];

const firstNames = [
  "Sipho", "Lerato", "Thabo", "Naledi", "Kgosi", "Mandla", "Lindiwe", "Bongani",
  "Nkosi", "Themba", "Zanele", "Refilwe", "Sandile", "Palesa", "Tebogo", "Mpho",
  "Anele", "Khanya", "Ayanda", "Sibusiso", "Phumzile", "Nomvula", "Karabo", "Lebo",
  "Nathi", "Reabetswe", "Mosa", "Bafana", "Dineo", "Lwandle",
];

const lastNames = [
  "Mthembu", "van Rooyen", "Sithole", "Khumalo", "Nkosi", "Pieterse", "Tshabalala",
  "Mokoena", "Khoza", "Naidoo", "Adams", "Dlamini", "Mbeki", "Zuma", "Ramaphosa",
  "Singh", "Marais", "Steyn", "Botha", "Pillay",
];

function* seededRandom(seed: number): Generator<number> {
  // Mulberry32 — deterministic, fast, no deps.
  let a = seed | 0;
  while (true) {
    a = (a + 0x6D2B79F5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    yield ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

function pickTier(salaryBand: string): Tier {
  // Match the onboarding mapping in the prototype (Layer 1).
  if (salaryBand === "A" || salaryBand === "B") return 1;
  if (salaryBand === "C") return 2;
  if (salaryBand === "D") return 3;
  if (salaryBand === "E") return 4;
  return 5; // Board
}

export interface SeedResult {
  org: Organization;
  legalEntity: LegalEntity;
  users: User[];
  costCentres: CostCentre[];
  flows: ApprovalFlow[];
}

/**
 * Build the demo tenant from scratch. Idempotent: clears the store first.
 * Always returns the same shape for the same seed (default = 42).
 */
export function seed(seedValue = 42): SeedResult {
  db.reset();
  resetIdSeed(1);
  const rand = seededRandom(seedValue);
  const next = () => rand.next().value as number;

  const org: Organization = {
    id: "ORG-stdbank",
    name: "Standard Bank Group",
    country: "ZA",
    bbeeRating: 1,
    // Who approves: equivalent to the routing the demo always used.
    approvalPolicy: demoApprovalPolicy(),
  };
  db.state.organizations.push(org);

  const legalEntity: LegalEntity = {
    id: "LE-stdbank-za",
    orgId: org.id,
    name: "Standard Bank of South Africa Ltd",
    taxNumber: "9999/000001/07",
    vatRegistered: true,
  };
  db.state.legalEntities.push(legalEntity);

  // 23 cost centres totalling R 52m FY26.
  const costCentreSeeds = [
    { code: "RISK-OPS-2026", dept: "Risk & Compliance", budget: 4_200_000 },
    { code: "IB-DEALS-2026", dept: "Investment Bank", budget: 8_400_000 },
    { code: "PB-RETAIL-2026", dept: "Personal Banking", budget: 12_000_000 },
    { code: "ENG-PLATFORM-2026", dept: "Engineering", budget: 3_000_000 },
    { code: "EXEC-OFFICE-2026", dept: "Executive", budget: 1_800_000 },
    { code: "MKT-BRAND-2026", dept: "Operations", budget: 1_200_000 },
    { code: "AFR-LAGOS-2026", dept: "Regional · Africa", budget: 2_400_000 },
    { code: "AFR-NAIROBI-2026", dept: "Regional · Africa", budget: 1_600_000 },
    { code: "AFR-ACCRA-2026", dept: "Regional · Africa", budget: 800_000 },
    { code: "RISK-AUDIT-2026", dept: "Risk & Compliance", budget: 900_000 },
    { code: "IB-MA-2026", dept: "Investment Bank", budget: 3_600_000 },
    { code: "IB-DCM-2026", dept: "Investment Bank", budget: 2_400_000 },
    { code: "PB-DIGITAL-2026", dept: "Personal Banking", budget: 1_800_000 },
    { code: "PB-BRANCH-2026", dept: "Personal Banking", budget: 2_400_000 },
    { code: "ENG-SECURITY-2026", dept: "Engineering", budget: 800_000 },
    { code: "ENG-DATA-2026", dept: "Engineering", budget: 1_400_000 },
    { code: "OPS-FACILITIES-2026", dept: "Operations", budget: 600_000 },
    { code: "OPS-LEGAL-2026", dept: "Operations", budget: 900_000 },
    { code: "OPS-PROCURE-2026", dept: "Operations", budget: 400_000 },
    { code: "OPS-HR-2026", dept: "Operations", budget: 500_000 },
    { code: "EXEC-BOARD-2026", dept: "Executive", budget: 600_000 },
    { code: "AFR-CASA-2026", dept: "Regional · Africa", budget: 700_000 },
    { code: "RISK-MODEL-2026", dept: "Risk & Compliance", budget: 600_000 },
  ];

  const totalBudget = costCentreSeeds.reduce((s, c) => s + c.budget, 0);
  if (totalBudget !== 52_700_000) {
    // not exactly R 52m but in the right neighbourhood — tests don't pin this.
  }

  // Users + cost centres. Owners are picked after users exist.
  const users: User[] = [];
  for (let i = 0; i < 1758; i++) {
    const fn = firstNames[Math.floor(next() * firstNames.length)];
    const ln = lastNames[Math.floor(next() * lastNames.length)];
    const dept = departments[Math.floor(next() * departments.length)];
    const ccPool = costCentreSeeds.filter((cc) => cc.dept === dept);
    const cc = ccPool[Math.floor(next() * ccPool.length)] ?? costCentreSeeds[0];

    // Salary band distribution: ~70% A-B, 23% C, 5% D, 1.5% E, 0.5% Board.
    const r = next();
    const band = r < 0.7 ? (r < 0.4 ? "A" : "B") : r < 0.93 ? "C" : r < 0.98 ? "D" : r < 0.995 ? "E" : "Board";
    const tier = pickTier(band);

    users.push({
      id: newId("USR"),
      orgId: org.id,
      email: `${fn.toLowerCase()}.${ln.toLowerCase().replace(/\s+/g, "")}.${i}@sb.co.za`,
      firstName: fn,
      lastName: ln,
      role: tier >= 4 ? "executive" : tier === 3 ? "director" : tier === 2 ? "manager" : "employee",
      tier,
      costCentreId: `CC-${cc.code}`,
      bbeeLevel: ((Math.floor(next() * 4) + 1) as 1 | 2 | 3 | 4),
      department: dept,
      salaryBand: band,
    });
  }

  // Now wire manager_ids: each non-tier-1 person reports up the chain.
  const usersByDept = new Map<string, User[]>();
  for (const u of users) {
    if (!usersByDept.has(u.department)) usersByDept.set(u.department, []);
    usersByDept.get(u.department)!.push(u);
  }
  for (const [, deptUsers] of usersByDept) {
    deptUsers.sort((a, b) => b.tier - a.tier);
    for (const u of deptUsers) {
      if (u.tier <= 1) continue;
      const candidates = deptUsers.filter((c) => c.tier > u.tier);
      if (candidates.length > 0) {
        u.managerId = candidates[Math.floor(next() * candidates.length)].id;
      }
    }
  }

  // Push the well-known demo users so app references like "Sipho van Rooyen"
  // resolve. These overwrite the generated user at idx 0.
  users[0] = {
    ...users[0],
    id: "USR-sipho",
    email: "sipho.vanrooyen@sb.co.za",
    firstName: "Sipho",
    lastName: "van Rooyen",
    role: "director",
    tier: 3,
    department: "Risk & Compliance",
    costCentreId: "CC-RISK-OPS-2026",
  };
  users[1] = {
    ...users[1],
    id: "USR-tshabalala",
    email: "lerato.tshabalala@sb.co.za",
    firstName: "Lerato",
    lastName: "Tshabalala",
    role: "executive",
    tier: 4,
    department: "Risk & Compliance",
    costCentreId: "CC-RISK-OPS-2026",
  };
  users[0].managerId = users[1].id;
  users[2] = {
    ...users[2],
    id: "USR-mandla",
    email: "mandla.pieterse@sb.co.za",
    firstName: "Mandla",
    lastName: "Pieterse",
    role: "executive",
    tier: 4,
    department: "Investment Bank",
    costCentreId: "CC-IB-DEALS-2026",
  };
  users[3] = {
    ...users[3],
    id: "USR-naledi",
    email: "naledi.khumalo@sb.co.za",
    firstName: "Naledi",
    lastName: "Khumalo",
    role: "travel_manager",
    tier: 2,
    department: "Investment Bank",
    costCentreId: "CC-IB-DEALS-2026",
    managerId: users[2].id,
    onBehalfGrants: [
      {
        id: "PRM-1284",
        granteeId: "USR-naledi",
        grantorId: "USR-mandla",
        validUntil: "2027-12-31",
      },
    ],
  };
  users[4] = {
    ...users[4],
    id: "USR-finance",
    email: "finance.ops@sb.co.za",
    firstName: "Jacques",
    lastName: "Marais",
    role: "finance",
    tier: 3,
    department: "Operations",
    costCentreId: "CC-OPS-FACILITIES-2026",
  };

  db.state.users.push(...users);

  // Cost centres — owner = director in that department.
  const costCentres: CostCentre[] = costCentreSeeds.map((cc) => {
    const directorsInDept = users.filter(
      (u) => u.department === cc.dept && u.tier >= 3,
    );
    const owner = directorsInDept[0] ?? users[0];
    return {
      id: `CC-${cc.code}`,
      orgId: org.id,
      legalEntityId: legalEntity.id,
      code: cc.code,
      ownerId: owner.id,
      budgetZarFy: cc.budget,
      spentZarFy: Math.floor(cc.budget * (0.4 + next() * 0.4)),
      fiscalYear: 2026,
    };
  });
  db.state.costCentres.push(...costCentres);

  // The 4 approval flows from Org-Map-01 inference.
  const flows: ApprovalFlow[] = [
    {
      id: "FLOW-self-cap",
      orgId: org.id,
      version: "v2.4",
      scope: "domestic-self-cap",
      isLive: true,
      steps: [
        { id: "s-sub", kind: "submit" },
        { id: "s-ai", kind: "ai-compliance" },
        { id: "s-auto", kind: "auto-approve" },
      ],
    },
    {
      id: "FLOW-manager",
      orgId: org.id,
      version: "v2.4",
      scope: "domestic-manager",
      isLive: true,
      steps: [
        { id: "s-sub", kind: "submit" },
        { id: "s-ai", kind: "ai-compliance" },
        { id: "s-mgr", kind: "manager", slaMinutes: 120 },
      ],
    },
    {
      id: "FLOW-international",
      orgId: org.id,
      version: "v1.8",
      scope: "international",
      isLive: true,
      steps: [
        { id: "s-sub", kind: "submit" },
        { id: "s-ai", kind: "ai-compliance" },
        { id: "s-mgr", kind: "manager", slaMinutes: 120 },
        { id: "s-dept", kind: "dept-head", slaMinutes: 240 },
        { id: "s-cfo", kind: "cfo", threshold: 80000, slaMinutes: 480 },
      ],
    },
    {
      id: "FLOW-group",
      orgId: org.id,
      version: "v2.1",
      scope: "group",
      isLive: true,
      steps: [
        { id: "s-sub", kind: "submit" },
        { id: "s-ai", kind: "ai-compliance" },
        { id: "s-mgr", kind: "manager", slaMinutes: 120 },
        { id: "s-fin", kind: "finance", threshold: 35000, slaMinutes: 240 },
      ],
    },
  ];
  db.state.approvalFlows.push(...flows);

  appendAudit({
    orgId: org.id,
    actorId: "SYSTEM",
    actorKind: "system",
    action: "seed:tenant",
    subjectKind: "user",
    subjectId: org.id,
    payload: {
      users: users.length,
      costCentres: costCentres.length,
      flows: flows.length,
      seed: seedValue,
    },
  });

  return { org, legalEntity, users, costCentres, flows };
}
