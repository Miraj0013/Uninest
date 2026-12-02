<?php

namespace Database\Seeders;

use App\Enums\AttemptStatus;
use App\Enums\ExamFormat;
use App\Enums\ExamVisibility;
use App\Models\Comment;
use App\Models\Course;
use App\Models\Exam;
use App\Models\Post;
use App\Models\PostVote;
use App\Models\User;
use App\Notifications\ActivityNotification;
use App\Services\ExamGrader;
use Illuminate\Database\Seeder;
use RuntimeException;

/**
 * Demo content for reviewing and presenting UniNest: four students, community posts with
 * threaded comments and votes, public exams with leaderboard results, and notifications.
 *
 *   php artisan db:seed --class=DemoSeeder
 *
 * Every demo account uses the password below (test-only value; never use it for real accounts).
 * Safe to run again: it skips everything if the demo accounts already exist. Refuses to run in production.
 */
class DemoSeeder extends Seeder
{
    public const PASSWORD = 'uninest-demo-2026';

    public const USERS = [
        'nadia@uninest.test' => 'Nadia Rahman',
        'arif@uninest.test' => 'Arif Hossain',
        'mim@uninest.test' => 'Mim Akter',
        'tahmid@uninest.test' => 'Tahmid Islam',
    ];

    public function run(ExamGrader $grader): void
    {
        if (app()->environment('production')) {
            throw new RuntimeException('DemoSeeder must not run in production.');
        }
        $this->call(CatalogSeeder::class);
        if (User::query()->where('email', array_key_first(self::USERS))->exists()) {
            $this->command?->info('Demo data already exists; nothing to do.');

            return;
        }

        $users = collect(self::USERS)->map(fn ($name, $email) => User::factory()->create([
            'name' => $name, 'email' => $email, 'password' => self::PASSWORD,
        ]))->values();
        [$nadia, $arif, $mim, $tahmid] = $users->all();
        $dsa = Course::query()->where('code', 'CSE 2101')->first();
        $algo = Course::query()->where('code', 'CSE 2201')->first();
        $db = Course::query()->where('code', 'CSE 3101')->first();

        // --- Community posts -------------------------------------------------------------
        $posts = [
            [$nadia, $algo, 'How I finally understood PERT and the critical path',
                "After three tries, this is what worked for me:\n\n1. Draw the network first, every activity as an arrow.\n2. Do the forward pass for earliest times, then the backward pass for latest times.\n3. Slack = latest - earliest. Activities with zero slack form the critical path.\n\nFor expected time use te = (O + 4M + P) / 6. Our handout prints it without the /6, but its worked values use it. Check the numbers yourself!", 3],
            [$arif, $dsa, 'Study group for the Data Structures midterm (Saturday, library room 3)',
                "We're meeting Saturday at 10:00 to go through trees, heaps and hashing. Bring past papers. Everyone from Section A and B is welcome.", 2],
            [$mim, $db, 'Normalization cheat sheet: 1NF to BCNF in one page',
                "1NF: atomic values, no repeating groups.\n2NF: 1NF + no partial dependency on part of a composite key.\n3NF: 2NF + no transitive dependency.\nBCNF: every determinant is a candidate key.\n\nI uploaded my full notes to the Library under CSE 3101.", 4],
            [$tahmid, null, 'Tip: use Exam Studio to quiz each other before exams',
                "I made a 10-minute MCQ quiz on sorting algorithms. Try it and let's see who tops the leaderboard 😄", 1],
        ];
        $created = [];
        foreach ($posts as $i => [$author, $course, $title, $body, $upvotes]) {
            $post = Post::query()->forceCreate([
                'user_id' => $author->id, 'course_id' => $course?->id, 'title' => $title, 'body' => $body,
                'created_at' => now()->subHours(30 - $i * 7), 'updated_at' => now()->subHours(30 - $i * 7),
            ]);
            foreach ($users->reject(fn ($u) => $u->is($author))->take($upvotes) as $voter) {
                PostVote::query()->create(['post_id' => $post->id, 'user_id' => $voter->id, 'value' => 1]);
            }
            $created[] = $post;
        }
        $c1 = Comment::query()->forceCreate(['post_id' => $created[0]->id, 'user_id' => $arif->id, 'body' => 'This is gold. The /6 thing confused me too, thanks for pointing it out!']);
        Comment::query()->forceCreate(['post_id' => $created[0]->id, 'user_id' => $nadia->id, 'parent_id' => $c1->id, 'body' => 'Glad it helped! Ask the reader assistant about the handout, it points to the exact page.']);
        Comment::query()->forceCreate(['post_id' => $created[0]->id, 'user_id' => $mim->id, 'body' => 'Could you share an example with slack calculations?']);
        Comment::query()->forceCreate(['post_id' => $created[1]->id, 'user_id' => $tahmid->id, 'body' => "I'm in. Can we also cover AVL rotations?"]);
        Comment::query()->forceCreate(['post_id' => $created[2]->id, 'user_id' => $nadia->id, 'body' => 'Saving this before the exam 🙌']);

        // --- Exams -------------------------------------------------------------------------
        $sorting = $this->exam($tahmid, $dsa, 'Sorting algorithms speed quiz', 'Ten minutes, five questions. No negative marking.', ExamFormat::Mcq, 10, [
            ['mcq', 'What is the worst-case time complexity of quicksort?', ['O(n log n)', 'O(n²)', 'O(n)', 'O(log n)'], 1, 2, 'A bad pivot (e.g. already sorted input) splits into n-1 and 0 every time.'],
            ['mcq', 'Which sorting algorithm is stable?', ['Quicksort', 'Heapsort', 'Merge sort', 'Selection sort'], 2, 2, 'Merge sort keeps equal elements in their original order.'],
            ['mcq', 'Best-case complexity of insertion sort?', ['O(n)', 'O(n log n)', 'O(n²)', 'O(1)'], 0, 2, 'Already sorted input needs one comparison per element.'],
            ['mcq', 'Heapsort uses which data structure?', ['Stack', 'Binary heap', 'Queue', 'Hash table'], 1, 2, null],
            ['mcq', 'Counting sort is efficient when…', ['keys are floating point', 'the key range is small', 'the input is a linked list', 'memory is very limited'], 1, 2, 'Its time is O(n + k) for key range k.'],
        ]);
        $pert = $this->exam($nadia, $algo, 'PERT & CPM practice (mixed)', 'MCQs are marked instantly; the written answer will be marked by the AI assistant.', ExamFormat::Mixed, 20, [
            ['mcq', 'In PERT, the expected time of an activity is…', ['(O + M + P) / 3', '(O + 4M + P) / 6', 'O + 4M + P', '(O + 2M + P) / 4'], 1, 3, 'te = (O + 4M + P) / 6 weights the most likely time four times.'],
            ['mcq', 'Activities on the critical path have a slack of…', ['zero', 'one day', 'the project duration', 'any value'], 0, 2, null],
            ['cq', 'Explain how the forward and backward passes are used to find the critical path.', null, null, 5, null, 'Forward pass gives earliest start/finish; backward pass gives latest start/finish; slack = LS - ES; zero-slack activities form the critical path.'],
        ]);
        $this->exam($mim, $db, 'Normalization basics', 'Written questions about normal forms.', ExamFormat::Cq, 30, [
            ['cq', 'Define 3NF and give an example of a transitive dependency.', null, null, 5, null, 'A table is in 3NF if it is in 2NF and no non-key attribute depends on another non-key attribute. Example: StudentID → DeptID → DeptName.'],
            ['cq', 'Why can BCNF decomposition lose dependency preservation?', null, null, 5, null, 'Splitting to make every determinant a key can separate attributes of a functional dependency into different tables.'],
        ]);

        // Results on the leaderboards: [student, exam, chosen MCQ options, seconds taken]
        $this->attempt($grader, $nadia, $sorting, [1, 2, 0, 1, 1], 240);
        $this->attempt($grader, $arif, $sorting, [1, 2, 0, 1, 0], 310);
        $this->attempt($grader, $mim, $sorting, [0, 2, 0, 1, 1], 420);
        $this->attempt($grader, $arif, $pert, [1, 0], 600, ['Forward pass computes earliest times, backward pass latest times; zero slack = critical.']);

        $nadia->notify(new ActivityNotification('post_comment', 'Arif Hossain commented on your post "How I finally understood PERT and the critical path"', "/posts/{$created[0]->id}#comment-{$c1->id}",
            ['actor' => $arif->name, 'subject' => 'How I finally understood PERT and the critical path']));
        $this->command?->info('Demo data created. Log in as nadia@uninest.test (or arif / mim / tahmid) with password '.self::PASSWORD);
    }

    /** @param list<array> $questions [type, prompt, options, correct, marks, explanation, model answer] */
    private function exam(User $author, ?Course $course, string $title, string $description, ExamFormat $format, int $minutes, array $questions): Exam
    {
        $exam = Exam::query()->forceCreate([
            'user_id' => $author->id, 'course_id' => $course?->id, 'title' => $title, 'description' => $description,
            'format' => $format, 'visibility' => ExamVisibility::Public, 'source' => 'user', 'duration_minutes' => $minutes, 'published' => true,
        ]);
        foreach ($questions as $i => $q) {
            $exam->questions()->create([
                'position' => $i + 1, 'type' => $q[0], 'prompt' => $q[1], 'options' => $q[2], 'correct_option' => $q[3],
                'marks' => $q[4], 'explanation' => $q[5] ?? null, 'model_answer' => $q[6] ?? null,
            ]);
        }

        return $exam;
    }

    private function attempt(ExamGrader $grader, User $student, Exam $exam, array $choices, int $seconds, array $written = []): void
    {
        $started = now()->subDay();
        $attempt = $exam->attempts()->create([
            'user_id' => $student->id, 'status' => AttemptStatus::InProgress, 'started_at' => $started,
            'deadline_at' => $started->copy()->addSeconds($seconds), 'max_score' => (int) $exam->questions()->sum('marks'),
        ]);
        $mcq = $exam->questions()->where('type', 'mcq')->get()->values();
        $cq = $exam->questions()->where('type', 'cq')->get()->values();
        foreach ($mcq as $i => $question) {
            $attempt->answers()->create(['exam_question_id' => $question->id, 'selected_option' => $choices[$i] ?? null]);
        }
        foreach ($cq as $i => $question) {
            $attempt->answers()->create(['exam_question_id' => $question->id, 'text_answer' => $written[$i] ?? null]);
        }
        $grader->submit($attempt);  // submitted_at = the deadline, i.e. $seconds after starting
    }
}
