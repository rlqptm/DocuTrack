// Optional SQL integration check: install @electric-sql/pglite in a temporary folder.
// Run: NODE_PATH=/path/to/temp/node_modules node tests/test_pickup_sql.cjs /path/to/backend/schema.sql
const { PGlite } = require('@electric-sql/pglite');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const db = new PGlite();
  let checks = 0;
  const check = (actual, expected) => { assert.deepEqual(actual, expected); checks++; };
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    await db.exec(fs.readFileSync(process.argv[2] || path.join(__dirname, '../backend/schema.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../backend/pickup_booking.sql'), 'utf8'));
    // Applying the migration again should also work.
    await db.exec(fs.readFileSync(path.join(__dirname, '../backend/pickup_booking.sql'), 'utf8'));
    const owner = '00000000-0000-0000-0000-000000000001';
    const other = '00000000-0000-0000-0000-000000000002';
    await db.query("INSERT INTO users(id,name,email,password_hash,password_salt) VALUES ($1,'Demo','demo@test','test','test')", [owner]);
    await db.exec("INSERT INTO catalog(id,\"group\",name) VALUES ('d1',0,'TOR'); UPDATE pickup_settings SET days='[0,1,2,3,4,5,6]', \"limit\"=1 WHERE id=1;");
    await db.query(`INSERT INTO requests(id,uid,student_name,student_no,doc_id,type,purpose,copies,reqs,files,status,history)
      VALUES ('R1',$1,'Demo','123','d1','TOR','School',1,'[]','{}','Ready for pickup','[]'),
             ('R2',$1,'Demo','123','d1','TOR','School',1,'[]','{}','Ready for pickup','[]')`, [owner]);
    const future = (await db.query("SELECT ((now() AT TIME ZONE 'Asia/Manila')::date + 2)::text AS day")).rows[0].day;
    async function snapshot(id) {
      return (await db.query('SELECT status,files,history,pickup FROM requests WHERE id=$1', [id])).rows[0];
    }
    async function book(id, day, expected, uid=owner) {
      const current = expected || await snapshot(id);
      return (await db.query('SELECT * FROM docutrack_book_pickup($1,$2,$3::jsonb,$4::jsonb)',
        [id, uid, JSON.stringify(current), JSON.stringify({...current, pickup: {date: day}})])).rows;
    }
    const booked = await book('R1', future);
    check(booked.length, 1);
    check(booked[0].pickup.date, future);
    check(booked[0].pickup.auto, false);
    check((await book('R2', future)).length, 0); // full day
    check((await snapshot('R2')).pickup, null);
    check((await book('R1', future, null, other)).length, 0); // wrong owner
    check((await book('R1', '2020-01-01')).length, 0);
    check((await book('R1', 'invalid')).length, 0);
    check((await book('R1', future, {...await snapshot('R1'), files:{stale:true}})).length, 0);
    await db.query('UPDATE pickup_settings SET closed=$1::jsonb WHERE id=1', [JSON.stringify([future])]);
    check((await book('R1', future)).length, 0);
    await db.exec("UPDATE pickup_settings SET closed='[]' WHERE id=1;");
    // Direct registrar table updates must also respect capacity.
    await assert.rejects(db.query('UPDATE requests SET pickup=$1::jsonb WHERE id=\'R2\'', [JSON.stringify({date:future})]), /full/);
    checks++;
    check((await snapshot('R2')).pickup, null);
    check((await db.query("SELECT has_function_privilege('authenticated','docutrack_book_pickup(text,uuid,jsonb,jsonb)','EXECUTE') AS allowed")).rows[0].allowed, false);
    check((await db.query("SELECT has_function_privilege('anon','docutrack_book_pickup(text,uuid,jsonb,jsonb)','EXECUTE') AS allowed")).rows[0].allowed, false);
    check((await db.query("SELECT has_function_privilege('service_role','docutrack_book_pickup(text,uuid,jsonb,jsonb)','EXECUTE') AS allowed")).rows[0].allowed, true);
    console.log(`Passed ${checks} SQL integration assertions in embedded PostgreSQL.`);
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
