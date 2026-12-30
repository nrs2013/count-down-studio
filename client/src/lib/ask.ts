// 画面の中に出す確認の窓。
//
// ブラウザ標準の confirm() / alert() は、出ている間このアプリの動きを丸ごと
// 止める。出力窓も一緒に止まるので、本番中に「END SHOW」などの確認を出して
// いる間、舞台袖の残り時間が凍り、その間の MIDI も受けられなかった。
// こちらは止めないので、確認中もカウントと MIDI と cue が動き続ける。

let closeCurrent: ((ok: boolean) => void) | null = null;

function open(message: string, withCancel: boolean): Promise<boolean> {
  // 二重に出さない。前の窓は「やめる」扱いで閉じる。
  closeCurrent?.(false);

  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.dataset.testid = "ask-dialog";
    back.setAttribute("role", "dialog");
    back.setAttribute("aria-modal", "true");
    back.style.cssText =
      "position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;background:rgba(10,10,10,0.72);";

    const box = document.createElement("div");
    box.style.cssText =
      "width:min(440px,92vw);padding:24px;border-radius:4px;background:#141312;border:0.5px solid #2c2a27;font-family:'Noto Sans JP','Inter',sans-serif;";

    const text = document.createElement("p");
    text.textContent = message;
    text.style.cssText = "margin:0 0 20px;color:#fafaf8;font-size:14px;line-height:1.7;white-space:pre-wrap;";
    box.appendChild(text);

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const makeButton = (label: string, testId: string, main: boolean) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.dataset.testid = testId;
      b.style.cssText =
        "padding:8px 18px;border-radius:4px;font-size:13px;color:#fafaf8;cursor:pointer;font-family:inherit;" +
        (main
          ? "border:0.5px solid #c186c8;background:rgba(193,134,200,0.18);"
          : "border:0.5px solid rgba(250,250,248,0.45);background:rgba(250,250,248,0.06);");
      row.appendChild(b);
      return b;
    };
    const cancel = withCancel ? makeButton("やめる", "ask-cancel", false) : null;
    const ok = makeButton("OK", "ask-ok", true);
    box.appendChild(row);
    back.appendChild(box);

    const returnFocus = document.activeElement as HTMLElement | null;
    const close = (result: boolean) => {
      if (closeCurrent !== close) return;
      closeCurrent = null;
      window.removeEventListener("keydown", onKey, true);
      back.remove();
      // 文字の欄に戻すと cue のキーが効かなくなるので、欄以外の時だけ戻す
      if (returnFocus && !/^(INPUT|TEXTAREA|SELECT)$/.test(returnFocus.tagName)) returnFocus.focus?.();
      resolve(result);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(false);
      } else if (e.key === "Tab") {
        // 後ろの画面へ抜けないよう、ボタンの間だけを行き来させる
        e.preventDefault();
        (document.activeElement === ok && cancel ? cancel : ok).focus();
      }
    };
    closeCurrent = close;
    ok.addEventListener("click", () => close(true));
    cancel?.addEventListener("click", () => close(false));
    window.addEventListener("keydown", onKey, true);
    document.body.appendChild(back);
    ok.focus();
  });
}

export const askConfirm = (message: string) => open(message, true);
export const askNotice = (message: string) => open(message, false);
