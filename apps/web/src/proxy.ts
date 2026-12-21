import { NextRequest, NextResponse } from "next/server";

export const proxy = (request: NextRequest) => {
  const key = process.env.CUE_DESKTOP_KEY;
  if (!key) return NextResponse.next();

  if (
    request.headers.get("host") !== "127.0.0.1:43817" ||
    request.headers.get("x-cue-desktop-key") !== key
  ) {
    return new NextResponse("Not available", {
      status: 403,
    });
  }

  return NextResponse.next();
};
