export function App() {
  const ignoredTitleKey = "ignored.title";
  const settingsTitleKey = "settings.title";
  const title = t("profile.title");
  // i18n-ignore
  const ignoredTitle = t(ignoredTitleKey);
  const settingsTitle = t(settingsTitleKey);

  return (
    <main>
      <h1>{title}</h1>
      <h2>{settingsTitle}</h2>
      <h2>{ignoredTitle}</h2>
      <Trans i18nKey="common.submit" />
      {/* i18n-ignore */}
      <button type="button" title="忽略标题">忽略按钮</button>
      <button type="button" title="编辑">保存</button>
      <button type="button">{"删除"}</button>
    </main>
  );
}
