"use client";

import Image from "next/image";

type AppLoadingProps = { message?: string };

export default function AppLoading({ message = "Preparing your KizzPay experience..." }: AppLoadingProps) {
  return (
    <main className="kp-app-loading" role="status" aria-live="polite" aria-busy="true">
      <div className="kp-app-loading__content">
        <div className="kp-app-loading__mark"><Image src="/images/kizzpay-mark.png" alt="" width={39} height={39} priority /></div>
        <p className="kp-app-loading__brand">KizzPay</p>
        <p className="kp-app-loading__label">{message}</p>
        <div className="kp-app-loading__track" aria-hidden="true"><span /></div>
      </div>
    </main>
  );
}
