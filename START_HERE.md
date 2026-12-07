# শুরু করুন এখানে
১. ZIP Extract All করে Factory_Interlock_Starter_Kit folder Antigravity-তে local workspace হিসেবে Open Folder করুন। .agents folder-টি যেন থাকে। Node.js 24 ও Git ইনস্টল করুন; terminal-এ node -v, npm -v, git --version দেখে নিন। আলাদা PostgreSQL, MongoDB বা Docker লাগবে না।
২. MASTER_PROMPT.md-এর সম্পূর্ণ লেখা Agent chat-এ paste করুন। Plan review করুন। Agent-কে workspace-এ code লেখা ও স্বাভাবিক install/test command চালানোর অনুমতি দিন; অচেনা বা destructive command অনুমোদন করবেন না।
৩. প্রথমে backend safety tests, তারপর database ও API, সবশেষে React dashboard। Agent-এর docs/PROGRESS.md দেখে কাজ বুঝুন। নিজের হাতে UI ও API পরীক্ষা করুন।
৪. Chat limit/error হলে নতুন chat-এ লিখুন: “Read MASTER_PROMPT.md, docs/PROGRESS.md and all six workspace skills. Inspect existing files and continue from the first incomplete milestone. Fix failing tests before adding features. Do not restart or overwrite working code.”
৫. README-এর actual run/test commands দিয়ে fresh run করুন। GitHub-এ code push করার আগে secrets, database এবং private assessment PDF বাদ আছে কি না দেখুন। Repository public করুন অথবা evaluator-কে access দিন; form-এ repository link ও চাওয়া technical summary দিন।

এটি ready-made solution নয়, বরং AI-guided starter resource। Assessment PDF-এর সঙ্গে requirements মিলিয়ে নিন। বাস্তব শিল্পকারখানায় ব্যবহারের উপযোগী safety-certified software নয়।
