"use client";

import { Button as ButtonPrimitive } from "@base-ui/react/button";
import type { ComponentProps } from "react";

export function Button({
  variant = "secondary", className, ...props
}: ComponentProps<typeof ButtonPrimitive> & { variant?: "primary" | "secondary" | "ghost" }) {
  return <ButtonPrimitive className={["button", `button-${variant}`, className].filter(Boolean).join(" ")} {...props} />;
}
