for (const step of ['deploy', 'seed', 'scenario', 'integrity']) {
  console.log(`\n=== ${step} ===`)
  await import(`./${step}.ts`)
}
