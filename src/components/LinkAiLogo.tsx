export function LinkAiLogo() {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <svg
        width="30"
        height="26"
        viewBox="0 0 34 30"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0 drop-shadow-[0_0_10px_rgba(168,85,247,0.45)]"
      >
        <defs>
          <linearGradient id="linkAiWaveGrad" x1="0" y1="0" x2="0" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#C084FC" />
            <stop offset="55%" stopColor="#9333EA" />
            <stop offset="100%" stopColor="#6D28D9" />
          </linearGradient>
        </defs>
        <rect x="1" y="11" width="3.5" height="8" rx="1.75" fill="url(#linkAiWaveGrad)" />
        <rect x="7" y="6" width="3.5" height="18" rx="1.75" fill="url(#linkAiWaveGrad)" />
        <rect x="13" y="2" width="3.5" height="26" rx="1.75" fill="url(#linkAiWaveGrad)" />
        <rect x="19" y="5" width="3.5" height="20" rx="1.75" fill="url(#linkAiWaveGrad)" />
        <rect x="25" y="9" width="3.5" height="12" rx="1.75" fill="url(#linkAiWaveGrad)" />
        <rect x="30.5" y="12" width="3.5" height="6" rx="1.75" fill="url(#linkAiWaveGrad)" />
      </svg>
      <span className="font-display text-xl sm:text-2xl font-bold tracking-tight whitespace-nowrap">
        <span className="text-white">LINK</span>
        <span className="text-[#9333EA]">-AI</span>
      </span>
    </div>
  );
}
