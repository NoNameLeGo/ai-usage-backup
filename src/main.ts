import "./styles.css";

const app = document.querySelector<HTMLDivElement>("#app");
if (app) {
  app.innerHTML = `
    <main class="boot">
      <img src="/icon.png" alt="" width="72" height="72" />
      <p class="eyebrow">AI USAGE BACKUP</p>
      <h1>正在整理你的本机档案</h1>
      <p>界面与核心引擎正在接入。所有备份只发生在你选择的目录。</p>
    </main>
  `;
}
