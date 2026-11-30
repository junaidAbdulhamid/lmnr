Publish this yourself. It was not posted.

Eval compare views show a score gap but not whether it's noise. I added paired bootstrap CIs + an "indistinguishable at this n" label to @lmnrai's compare view (issue #2503). On 40 adjacent gaps among 45 public SWE-bench Verified runs, 34 were noise at n=500. @skull8888888888

No pull request link, and none was invented. https://github.com/junaidAbdulhamid/lmnr is a public empty repository (default branch `main`, no commits). This environment can see that account through Cursor's GitHub connection and cannot push to github.com, because local git has no GitHub credential. The branch with the change is `cursor/paired-bootstrap-eval-ci-0259`. Issue: https://github.com/lmnr-ai/lmnr/issues/2503

The 34 of 40 figure is measured, not the 132 of 133 line in the issue. Method and the runs that were left out are in UPSTREAM_PR.md. SWE-bench/experiments commit 40f164d5b8f1d249bf95a6df8b74b577fd8e519d.
