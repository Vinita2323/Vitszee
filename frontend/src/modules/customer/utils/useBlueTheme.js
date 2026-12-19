import { useEffect } from "react";

// The layout and a page can both ask for the theme, so count the users
// and only remove the class when the last one goes away.
let users = 0;

/** Turns on the blue customer theme (see html.home-theme in index.css) while mounted. */
export const useBlueTheme = () => {
  useEffect(() => {
    users += 1;
    document.documentElement.classList.add("home-theme");
    return () => {
      users -= 1;
      if (!users) document.documentElement.classList.remove("home-theme");
    };
  }, []);
};
