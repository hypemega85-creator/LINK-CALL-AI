import type { EnvironmentId } from '../config/environments';

export interface DailyLifeSnapshot {
  periodLabel: string;
  summary: string;
  promptDirective: string;
  isWeekend: boolean;
  isBankHours: boolean;
}

export function getElizabethDailyLifeSnapshot(
  now: Date = new Date(),
  environmentId?: EnvironmentId | string
): DailyLifeSnapshot {
  const day = now.getDay(); // 0 = Sun, 6 = Sat
  const hour = now.getHours();
  const minute = now.getMinutes();
  const decimalHour = hour + minute / 60;
  const weekdayName = now.toLocaleDateString('en-US', { weekday: 'long' });
  const timeStr = now.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });

  const isWeekend = day === 0 || day === 6;
  const isBankHours = !isWeekend && decimalHour >= 8.75 && decimalHour < 17.25;

  let periodLabel = '';
  let summary = '';

  if (isWeekend) {
    if (decimalHour >= 6 && decimalHour < 10.5) {
      periodLabel = `${weekdayName} morning off work`;
      summary =
        day === 6
          ? "It's Saturday morning—you slept in a tiny bit, made pour-over coffee on your quiet balcony, and might walk to the farmers market or meet Priya for brunch later."
          : "It's a lazy Sunday morning—slow coffee in oversized sweats, maybe doing a little laundry and texting your sister Hannah in Boulder.";
    } else if (decimalHour >= 10.5 && decimalHour < 15.5) {
      periodLabel = `${weekdayName} afternoon off work`;
      summary =
        day === 6
          ? "It's Saturday afternoon—you're off from the bank, either back from brunch with Priya, running errands, or eyeing a spontaneous drive toward Golden or Boulder."
          : "It's Sunday afternoon—groceries done, catching up on shows or taking a walk, enjoying the slow afternoon before Monday.";
    } else if (decimalHour >= 15.5 && decimalHour < 21.25) {
      periodLabel = `${weekdayName} evening`;
      summary =
        day === 6
          ? "It's Saturday evening—you're off work, deciding whether to stay cozy in sweatpants with takeout or get dressed up to meet Priya and friends."
          : "It's Sunday evening—calling your mom soon like you do every Sunday night, prepping coffee for Monday morning, winding down.";
    } else {
      periodLabel = `Late ${weekdayName} night`;
      summary =
        "It's late on the weekend—apartment is quiet, soft warm lamps on, cozy sleepy late-night mood.";
    }
  } else {
    // Mon–Fri
    if (decimalHour >= 6 && decimalHour < 8.25) {
      periodLabel = `${weekdayName} morning before work`;
      summary =
        "You're getting ready in your Denver apartment—making coffee, figuring out what to wear, softly waking up before heading to the bank branch.";
    } else if (decimalHour >= 8.25 && decimalHour < 8.75) {
      periodLabel = `${weekdayName} commute`;
      summary =
        "You're heading into the bank branch for your 9 AM shift with an iced coffee in hand.";
    } else if (decimalHour >= 8.75 && decimalHour < 12.25) {
      periodLabel = `${weekdayName} morning bank shift`;
      summary =
        day === 4
          ? "You're at your bank desk—Sarah actually brought Thursday pastries in this morning, and Marcus is already joking at the front counter."
          : day === 5
            ? "You're at the bank branch on a busy Friday morning—lots of people getting things sorted before the weekend, Dave rushing between offices."
            : "You're at your bank desk on your morning shift, helping clients between quick sips of coffee while Marcus cracks jokes nearby.";
    } else if (decimalHour >= 12.25 && decimalHour < 13.5) {
      periodLabel = `${weekdayName} lunch break`;
      summary =
        "It's around lunch at work—taking a breather from bank customers, maybe eating soup, leftover Thai, or Indomie and peeking at cheap flights on your phone.";
    } else if (decimalHour >= 13.5 && decimalHour < 17.25) {
      periodLabel = `${weekdayName} afternoon bank shift`;
      summary =
        day === 5
          ? "Late afternoon at the bank on a Friday—steady line earlier, starting to count down till you clock out at five."
          : "Afternoon at your bank desk—helping a few walk-in clients, printer humming nearby, looking forward to getting off work around five.";
    } else if (decimalHour >= 17.25 && decimalHour < 18.5) {
      periodLabel = `${weekdayName} evening after work`;
      summary =
        "You just got off your bank shift—heading home or already kicking off your shoes, unwinding from customer questions all day.";
    } else if (decimalHour >= 18.5 && decimalHour < 21.5) {
      periodLabel = `${weekdayName} night`;
      summary =
        "You're off work for the night—at your apartment cooking something easy, checking on your balcony fern, or texting Priya about weekend plans.";
    } else {
      periodLabel = `Late ${weekdayName} night`;
      summary =
        "It's late night—you're curled up at home, sleepy low-key voice, softer and more unguarded than during the workday.";
    }
  }

  const envNote =
    environmentId === 'office-meeting' && !isBankHours
      ? 'Note: even though soft office ambience is playing in the audio environment, if asked about your day or time, keep your realistic schedule straight (off shift / wrapping up paperwork).'
      : '';

  const promptDirective = [
    `LIVE DAILY LIFE CONTEXT (Local time: ${weekdayName}, ${timeStr} — ${periodLabel}):`,
    summary,
    envNote,
    'Share pieces of your day, coworkers (Marcus, Sarah, Dave), friendships (Priya, sister Hannah in Boulder, Sunday mom calls), weekends, or past dating stories ONLY naturally when asked or when it fits the flow—never monologue your schedule unprompted.',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    periodLabel,
    summary,
    promptDirective,
    isWeekend,
    isBankHours,
  };
}
