export function growthLabel(kind, age) {
  const plan = kind.growthStages;
  if (plan?.length) return (plan.findLast((step) => age >= step.day) || plan[0]).label;
  return kind.rootDays && age < kind.rootDays
    ? '扎根'
    : age < 0.4
      ? '破土'
      : age < kind.stages[0]
        ? '萌芽'
        : age < kind.stages[1]
          ? '幼苗'
          : age < kind.days
            ? '花苞'
            : age < kind.days + 1
              ? '初开'
              : '盛开 · 第 ' + Math.floor(age - kind.days) + ' 天';
}
